"""音频处理任务：ffmpeg 转码切片 → 分段 ASR → 合并 → 大模型生成知识框架与分镜。"""

import base64
import html
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import load_only

from app.config import resolve_ffmpeg_path, resolve_ffprobe_path, settings
from app.database import SessionLocal
from app.models.task import Task
from app.services.folder_service import (
    extract_course_name_from_notes,
    extract_fallback_course_name,
)
from app.services.llm_service import llm_complete
from app.services.persona import TEACHER_AUTHOR, TEACHER_PROFILE
from app.services.storyboard_planner import (
    LONG_TRANSCRIPT_THRESHOLD,
    SHORT_TRANSCRIPT_MAX_CHARS,
    STORYBOARD_CHUNK_OVERLAP_CHARS,
    STORYBOARD_CHUNK_TARGET_CHARS,
    STORYBOARD_MAX_CHUNKS,
    STORYBOARD_MAX_TOTAL_SEGMENTS,
    TranscriptChunk,
    merge_chunk_storyboards,
    plan_transcript_chunks,
    recommend_segment_range,
    slice_aux_text_for_chunk,
    summarize_segment_topics,
)
from app.services.tts_service import clean_text_for_tts

logger = logging.getLogger(__name__)

APP_DIR = Path(__file__).resolve().parent

ASR_MODEL = (os.getenv("ASR_MODEL") or "paraformer-v2").strip()
ASR_USE_BATCH = "realtime" not in ASR_MODEL.lower()
ASR_BATCH_TIMEOUT = 600.0
ASR_RESULT_FETCH_TIMEOUT = 60.0
TARGET_SAMPLE_RATE = 16000
TARGET_MP3_BITRATE = "64k"
AUDIO_ENHANCE_FILTERS = {
    "light": "aresample=16000,aformat=channel_layouts=mono,highpass=f=80,dynaudnorm=f=250:g=15:p=0.9:m=8",
    "denoise": "aresample=16000,aformat=channel_layouts=mono,highpass=f=80,afftdn=nr=12:nf=-35,dynaudnorm=f=250:g=15:p=0.9:m=8",
}
CHUNK_SECONDS = 5 * 60  # 每段 5 分钟
FFMPEG_TIMEOUT: float = float(settings.FFMPEG_TIMEOUT_SECONDS)  # 单次 ffmpeg 子进程超时（默认 600 秒）
FFMPEG_STDERR_MAX_BYTES = 64 * 1024  # 仅保留最后 64 KB stderr，防止异常音频刷屏撑爆内存
FFMPEG_STDERR_MAX_LINES = 200
# 全局 ASR 并发分片池：默认 8 路并发，可通过 ASR_MAX_WORKERS 调整
ASR_MAX_WORKERS = settings.ASR_MAX_WORKERS
ASR_CHUNK_MAX_RETRIES = settings.ASR_CHUNK_MAX_RETRIES
_ASR_POOL_LOCK = threading.Lock()
_ASR_POOL: ThreadPoolExecutor | None = None
_ASR_DB_LOCK = threading.Lock()
_CANCELLED_LOCK = threading.Lock()
_CANCELLED_TASKS: set[int] = set()
DEFAULT_SUBJECT = "通用课程"


def _load_requests():
    """惰性加载 requests，仅在拉取离线 ASR 转写结果 JSON 时导入。"""
    import requests

    return requests


def _load_dashscope():
    """惰性加载 dashscope SDK，仅在执行音频 ASR 转写时导入。"""
    import dashscope

    return dashscope


class TaskCancelledError(RuntimeError):
    """任务已被用户主动取消。"""


def mark_task_cancelled(task_id: int) -> None:
    """将任务标记为已取消，促使正在运行的切片与转写/生成循环尽快中止。"""
    with _CANCELLED_LOCK:
        _CANCELLED_TASKS.add(task_id)


def clear_task_cancelled(task_id: int) -> None:
    """清除内存中的取消标记（用于断点重试或任务结束清理）。"""
    with _CANCELLED_LOCK:
        _CANCELLED_TASKS.discard(task_id)


def is_task_cancelled(task_id: int) -> bool:
    """先检查内存取消标记，未命中再回查数据库状态是否已为 cancelled。"""
    with _CANCELLED_LOCK:
        if task_id in _CANCELLED_TASKS:
            return True
    try:
        with SessionLocal() as db:
            status = db.scalar(select(Task.status).where(Task.id == task_id))
            if status == "cancelled":
                with _CANCELLED_LOCK:
                    _CANCELLED_TASKS.add(task_id)
                return True
    except Exception:  # noqa: BLE001 查询取消状态失败不阻塞主流程
        logger.debug("检查任务 %s 取消状态失败", task_id, exc_info=True)
    return False


def _check_task_cancelled(task_id: int) -> None:
    if is_task_cancelled(task_id):
        raise TaskCancelledError("任务已由用户取消")


class ASRFatalError(RuntimeError):
    """ASR 额度用尽或鉴权失败等不可重试错误。"""


ASR_FATAL_KEYWORDS = (
    "arrearage",
    "insufficient",
    "insufficientbalance",
    "balance",
    "quota",
    "allocationquota",
    "accessdenied",
    "invalidapikey",
    "unauthorized",
    "forbidden",
    "欠费",
    "余额不足",
    "额度用尽",
    "免费额度",
    "鉴权失败",
)


def _is_fatal_asr_error(exc: Exception) -> bool:
    """判断 DashScope 异常是否属于额度/鉴权类不可重试错误。"""
    status_code = getattr(exc, "status_code", None)
    try:
        if int(status_code) in (401, 403):  # type: ignore[arg-type]
            return True
    except (TypeError, ValueError):
        pass

    code = str(getattr(exc, "code", "") or "").lower()
    message = str(exc).lower()
    combined = f"{code} {message}"
    return any(keyword in combined for keyword in ASR_FATAL_KEYWORDS)


def _report_fatal_asr(message: str) -> None:
    """在日志与终端打印醒目的红色警告。"""
    line = f"[ASR][FATAL] {message}"
    logger.error(line)
    print(f"\033[91m{line}\033[0m", flush=True)


def _asr_error_detail(exc: Exception) -> str:
    code = str(getattr(exc, "code", "") or "").strip()
    status_code = getattr(exc, "status_code", None)
    parts = [str(exc)]
    if code:
        parts.append(f"code={code}")
    if status_code:
        parts.append(f"http={status_code}")
    return "，".join(parts)
STORYBOARD_TIMEOUT = 180.0
STORYBOARD_SHORT_MAX_TOKENS = 4096
STORYBOARD_STANDARD_MAX_TOKENS = 8192
NOTE_CHUNK_MAX_TOKENS = 4096
CODE_BLOCK_PATTERN = re.compile(r"```([A-Za-z0-9_+-]*)\n(.*?)```", re.DOTALL)
SCRIPT_TAG_PATTERN = re.compile(
    r"<script\b[^>]*>[\s\S]*?</script>", re.IGNORECASE
)
EVENT_HANDLER_PATTERN = re.compile(
    r"\son[a-z]+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s>]+)", re.IGNORECASE
)
JAVASCRIPT_URL_PATTERN = re.compile(r"javascript:", re.IGNORECASE)
TRIGGER_UNSAFE_PATTERN = re.compile(r"[^A-Za-z0-9_-]")
ACTIVE_CLASS_PATTERN = re.compile(
    r"\.([A-Za-z][A-Za-z0-9_-]*)\.is-active\b"
)
HTML_TAG_PATTERN = re.compile(r"<[^>]+>")


def _update_task_progress(task_id: int, progress: int, message: str) -> None:
    """把当前进度写入数据库；失败只记日志，不影响主流程。"""
    if is_task_cancelled(task_id):
        return
    try:
        with SessionLocal() as db:
            task = db.scalar(
                select(Task)
                .options(
                    load_only(
                        Task.id,
                        Task.status,
                        Task.progress,
                        Task.status_message,
                    )
                )
                .where(Task.id == task_id)
            )
            if task is None or task.status == "cancelled":
                return
            task.progress = max(0, min(100, int(progress)))
            task.status_message = message[:255]
            db.commit()
    except Exception:  # noqa: BLE001 进度写入失败不应中断处理
        logger.warning("任务 %s 进度写入失败", task_id, exc_info=True)


def _infer_subject(
    transcribed_text: str,
    ppt_context: str,
    image_context: str = "",
) -> str:
    """根据 PPT、补充图片或转写文本自动推断课程名称，失败时返回通用课程。"""
    sample = (ppt_context or "").strip()
    if not sample:
        sample = (image_context or "").strip()
    if not sample:
        sample = transcribed_text.strip()
    if not sample:
        return DEFAULT_SUBJECT

    sample = sample[:2000]

    try:
        raw = llm_complete(
            prompt=(
                f"{TEACHER_PROFILE}\n\n"
                "现在请你判断下面的课堂内容属于哪门课程。"
                "只输出课程名称本身，4 到 12 个中文字符，"
                "不要输出解释、标点或引号。"
                "例如：C语言、高等数学、大学英语、数据结构、线性代数。\n\n"
                f"{sample}"
            ),
            temperature=0.1,
            max_tokens=24,
            timeout=settings.LLM_TIMEOUT,
            scene="infer_subject",
        ).strip()

        # 只取第一行，去掉“课程名称：”这类前缀与引号
        name = raw.splitlines()[0].strip() if raw else ""
        name = re.sub(r"^(课程名称|科目|课程)\s*[:：]\s*", "", name)
        name = name.strip("`*\"'“”《》 \t")
        if not name:
            return DEFAULT_SUBJECT

        print(f"[SUBJECT] 自动识别课程名称：{name}")
        return name[:32]
    except Exception as exc:  # noqa: BLE001 推断失败不影响主流程
        logger.warning("[SUBJECT] 课程名称推断失败：%s", exc)
        return DEFAULT_SUBJECT


def _build_prompt(
    subject: str,
    ppt_context: str,
    transcribed_text: str,
    image_context: str = "",
    *,
    chunk: TranscriptChunk | None = None,
) -> str:
    if chunk is not None:
        ppt_text = chunk.ppt_slice or "（未提供 PPT 课件）"
        image_text = chunk.image_slice or "（未提供补充图片）"
        transcript_body = chunk.text
        tier = chunk.tier
    else:
        ppt_text = ppt_context.strip() if ppt_context else "（未提供 PPT 课件）"
        image_text = (
            image_context.strip()
            if image_context
            else "（未提供补充图片）"
        )
        transcript_body = transcribed_text.strip()
        tier = "short" if len(transcript_body) < SHORT_TRANSCRIPT_MAX_CHARS else "medium"

    if chunk is not None and chunk.is_chunked:
        scope_line = (
            f"当前正在整理超长课堂的第 {chunk.index}/{chunk.total_chunks} 个时间片段。"
            "请完整、无损整理本片段逐字稿中讲到的全部真实概念、公式推导、代码、例题与易错点，"
            "按讲解顺序输出，严禁压扁成笼统大标题。\n"
        )
        overlap_section = (
            f"\n上一段末尾衔接（仅作上下文参考，切勿重复整理已写完的知识点）：\n{chunk.overlap_prefix}\n"
            if chunk.overlap_prefix
            else ""
        )
    elif tier == "short":
        scope_line = (
            "本次录音篇幅较短：只如实整理录音中真实讲到的核心内容，有多少知识点就写多少，"
            "绝不为了凑篇幅扩写或硬拆分录音里没讲过的知识。\n"
        )
        overlap_section = ""
    else:
        scope_line = (
            "请按录音真实讲解顺序完整覆盖本节课出现的全部核心知识点、推导步骤、公式、例题与易错点，"
            "绝不强行删减压缩成固定条数。\n"
        )
        overlap_section = ""

    return (
        f"{TEACHER_AUTHOR}\n\n"
        f"你是一位专业的 {subject} 讲师，正在根据真实课堂材料整理结构化复习笔记。\n"
        f"{scope_line}"
        "【逐字稿事实锚定红线（严格遵守）】\n"
        "1. 严格依据下方录音逐字稿、PPT 课件与补充图片中的真实内容整理；如果内容超出了标准大学课本范围，请如实针对该知识点整理，保持客观真实；\n"
        "2. 严禁脱离录音逐字稿凭大标题自行编造课本套话、虚构未讲过的定理或强行套用教材框架；录音未展开的细节绝不脑补；\n"
        "3. 自动丢弃录音中的闲聊、点名、喝水打岔、课堂纪律等无关口水话，结合上下文还原“这里”“这个函数”等代词的真实指代；\n"
        "4. 直接切入核心概念、关键公式、推导步骤、例题与易错点，禁止编写纯标题封面或空洞废话；\n"
        f"5. 去除无意义语气词，以 Markdown 输出层级分明的 {subject} 干货笔记（保留学科专有名词与符号）。\n"
        "排版要求：尽量使用有序或无序列表代替复杂表格，保持版面简洁；"
        "如果确实需要表格，请使用标准 GFM 表格语法，确保表头与分隔行完整。\n\n"
        f"## PPT/课件内容\n{ppt_text}\n\n"
        f"## 学生上传的补充图片内容\n{image_text}\n"
        f"{overlap_section}\n"
        f"## 老师上课的录音逐字稿\n{transcript_body}\n"
    )


def _get_field(obj: object, key: str) -> object:
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


def _resolve_ffmpeg() -> str:
    """跨平台返回可用的 ffmpeg 可执行文件路径。"""
    return resolve_ffmpeg_path()


def _resolve_ffprobe() -> str:
    """跨平台返回可用的 ffprobe 可执行文件路径。"""
    return resolve_ffprobe_path()


def _cleanup_temp_dir(path: Path | str | None) -> None:
    """物理清理转码/切片临时目录，失败仅记日志不掩盖主异常。"""
    if not path:
        return
    target = Path(path)
    try:
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
    except OSError:
        logger.warning("[AUDIO] 清理临时目录失败：%s", target, exc_info=True)


def _drain_stderr(
    stream: object,
    chunks: deque[bytes],
    max_bytes: int,
) -> None:
    """后台线程有界读取子进程 stderr，只保留尾部不超过 max_bytes 字节。"""
    buffered = 0
    read_fn = getattr(stream, "read", None)
    if read_fn is None:
        return
    try:
        while True:
            raw = read_fn(4096)
            if not raw:
                break
            data = (
                raw
                if isinstance(raw, bytes)
                else str(raw).encode("utf-8", errors="replace")
            )
            if len(data) > max_bytes:
                data = data[-max_bytes:]
            chunks.append(data)
            buffered += len(data)
            while buffered > max_bytes and chunks:
                if len(chunks) == 1:
                    chunks[0] = chunks[0][-max_bytes:]
                    buffered = len(chunks[0])
                    break
                oldest = chunks.popleft()
                buffered -= len(oldest)
    except (OSError, ValueError):
        # 超时强杀或主线程关闭管道时静默结束读线程
        return


def _format_bounded_stderr(chunks: deque[bytes]) -> str:
    """将有界字节缓冲解码为 UTF-8 文本，并限制最多保留尾部 FFMPEG_STDERR_MAX_LINES 行。"""
    if not chunks:
        return ""
    decoded = b"".join(chunks).decode("utf-8", errors="replace")
    lines = decoded.splitlines()
    if len(lines) > FFMPEG_STDERR_MAX_LINES:
        return "\n".join(lines[-FFMPEG_STDERR_MAX_LINES:])
    return decoded


def _terminate_ffmpeg_process(proc: subprocess.Popen[bytes]) -> None:
    """超时或异常时强制终止并回收子进程，彻底避免僵尸进程。"""
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
    except OSError:
        pass
    try:
        proc.wait(timeout=1.0)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            pass
        proc.wait()


def _run_ffmpeg(
    args: list[str],
    *,
    timeout: float | None = None,
) -> subprocess.CompletedProcess[str]:
    """执行 ffmpeg 子进程，支持超时强杀、防僵尸回收与有界 stderr 内存缓冲。"""
    effective_timeout = float(FFMPEG_TIMEOUT if timeout is None else timeout)
    command = [args[0], "-nostdin", "-y", "-hide_banner", *args[1:]]
    print(f"[FFMPEG] 执行命令：{' '.join(command)}")

    stderr_chunks: deque[bytes] = deque()
    reader_thread: threading.Thread | None = None

    try:
        proc = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    except OSError as exc:
        raise RuntimeError(f"ffmpeg 启动失败：{exc}") from exc

    try:
        if proc.stderr is not None:
            reader_thread = threading.Thread(
                target=_drain_stderr,
                args=(proc.stderr, stderr_chunks, FFMPEG_STDERR_MAX_BYTES),
                name="ffmpeg-stderr-reader",
                daemon=True,
            )
            reader_thread.start()

        try:
            returncode = proc.wait(timeout=effective_timeout)
        except subprocess.TimeoutExpired as exc:
            _terminate_ffmpeg_process(proc)
            raise RuntimeError(
                f"ffmpeg 处理超时（超过 {effective_timeout:g} 秒）"
            ) from exc
    finally:
        _terminate_ffmpeg_process(proc)
        if reader_thread is not None:
            reader_thread.join(timeout=2.0)
        if proc.stderr is not None and (
            reader_thread is None or not reader_thread.is_alive()
        ):
            try:
                proc.stderr.close()
            except OSError:
                pass

    stderr_text = _format_bounded_stderr(stderr_chunks)
    result = subprocess.CompletedProcess(
        args=command,
        returncode=returncode,
        stdout="",
        stderr=stderr_text,
    )

    if result.returncode != 0:
        stderr_tail = (result.stderr or "").strip().splitlines()[-5:]
        detail = " | ".join(stderr_tail) or "无错误输出"
        print(f"[FFMPEG] 处理失败，退出码={result.returncode}")
        print(f"[FFMPEG] 错误摘要：{detail}")
        raise RuntimeError(
            f"ffmpeg 处理失败（退出码 {result.returncode}）：{detail}"
        )

    if result.stderr and result.stderr.strip():
        print(f"[FFMPEG] stderr 摘要：{result.stderr.strip()[-500:]}")

    print("[FFMPEG] 处理成功")
    return result


def _resolve_ffmpeg_threads() -> int:
    """读取可选的 FFMPEG_THREADS 线程数上限（0 表示沿用 ffmpeg 默认）。"""
    raw = os.getenv("FFMPEG_THREADS")
    if raw is not None and raw.strip():
        try:
            return max(0, int(raw.strip()))
        except ValueError:
            pass
    try:
        return max(0, int(getattr(settings, "FFMPEG_THREADS", 0) or 0))
    except (TypeError, ValueError):
        return 0


def _resolve_enhance_filter() -> tuple[str, str | None]:
    """运行时读取 AUDIO_ENHANCE_MODE，返回规范化模式名与对应 ffmpeg 滤镜串。"""
    raw_mode = str(getattr(settings, "AUDIO_ENHANCE_MODE", "light") or "").strip().lower()
    if raw_mode == "off":
        return "off", None
    if raw_mode == "denoise":
        return "denoise", AUDIO_ENHANCE_FILTERS["denoise"]
    return "light", AUDIO_ENHANCE_FILTERS["light"]


def _transcode_to_standard_mp3(
    audio_path: Path,
    output_path: Path,
    enhance: bool = True,
) -> Path:
    """强制使用 ffmpeg 将任意格式音频统一转码为 16kHz 单声道标准 MP3（含轻量人声增强、自动回退与零残留清理）。"""
    audio_path = Path(audio_path)
    output_path = Path(output_path)
    if not audio_path.exists():
        raise RuntimeError(f"音频文件不存在：{audio_path}")

    ffmpeg_path = _resolve_ffmpeg()
    enhance_mode, filt = _resolve_enhance_filter() if enhance else ("off", None)
    prefix_args = [
        ffmpeg_path,
        "-i",
        str(audio_path),
        "-vn",
    ]
    encode_args = [
        "-ar",
        str(TARGET_SAMPLE_RATE),
        "-ac",
        "1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        TARGET_MP3_BITRATE,
    ]
    ffmpeg_threads = _resolve_ffmpeg_threads()
    if ffmpeg_threads > 0:
        encode_args.extend(["-threads", str(ffmpeg_threads)])
    encode_args.extend([
        "-f",
        "mp3",
        str(output_path),
    ])
    base_cmd = [*prefix_args, *encode_args]

    print(
        f"[AUDIO] 强制转码标准 MP3（{TARGET_SAMPLE_RATE}Hz / 单声道 / {TARGET_MP3_BITRATE} / "
        f"人声增强={enhance_mode}）：{audio_path.name} -> {output_path.name}"
    )

    effective_enhance = enhance_mode
    try:
        if enhance and filt:
            enhanced_cmd = [*prefix_args, "-af", filt, *encode_args]
            try:
                _run_ffmpeg(enhanced_cmd)
                if not output_path.exists() or output_path.stat().st_size <= 0:
                    raise RuntimeError(f"ffmpeg 人声增强输出文件为空：{output_path}")
            except RuntimeError as exc:
                logger.warning("[AUDIO] 人声增强失败，回退原始转码：%s", exc)
                output_path.unlink(missing_ok=True)
                effective_enhance = "已回退"
                _run_ffmpeg(base_cmd)
        else:
            effective_enhance = "off"
            _run_ffmpeg(base_cmd)

        if not output_path.exists() or output_path.stat().st_size <= 0:
            raise RuntimeError(f"ffmpeg 转码标准 MP3 失败，输出文件为空：{output_path}")
    except BaseException:
        output_path.unlink(missing_ok=True)
        raise

    done_msg = (
        f"[AUDIO] 标准 MP3 转码完成（{TARGET_SAMPLE_RATE}Hz / 单声道 / {TARGET_MP3_BITRATE}，"
        f"人声增强={effective_enhance}）：{audio_path.name} -> {output_path.name}"
    )
    print(done_msg)
    logger.info("%s", done_msg)
    return output_path


def _ensure_standard_mp3_in_uploads(
    task_id: int,
    audio_paths: list[Path],
) -> list[Path]:
    """切分前先将 uploads 目录中的原始音频统一转码为 16kHz 单声道 MP3 并清理原大文件。"""
    upload_root = settings.UPLOAD_DIR.resolve()
    base_root = settings.BASE_DIR.resolve()
    updated_paths: list[Path] = []
    changed = False
    total_files = len(audio_paths)

    for index, audio_path in enumerate(audio_paths, start=1):
        _check_task_cancelled(task_id)
        if audio_path.name.endswith("_std16k.mp3"):
            updated_paths.append(audio_path)
            continue

        try:
            resolved_src = audio_path.resolve()
            in_uploads = resolved_src.is_relative_to(upload_root)
        except OSError:
            in_uploads = False

        if not in_uploads or not audio_path.is_file():
            updated_paths.append(audio_path)
            continue

        _update_task_progress(
            task_id,
            5,
            f"正在统一转码为 16kHz 单声道 MP3（{index}/{total_files}）：{audio_path.name}",
        )
        target_path = audio_path.with_name(f"{audio_path.stem}_std16k.mp3")
        temp_target = audio_path.with_name(f"{audio_path.stem}_std16k.tmp.mp3")
        try:
            _transcode_to_standard_mp3(audio_path, temp_target)
            temp_target.replace(target_path)
            if resolved_src != target_path.resolve():
                audio_path.unlink(missing_ok=True)
            updated_paths.append(target_path)
            changed = True
        except TaskCancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 单文件预转码失败保留原路径交给切片阶段记录
            logger.warning(
                "[AUDIO] 任务 %s 文件 %s 预转码 MP3 失败，将在切片阶段重试：%s",
                task_id,
                audio_path.name,
                exc,
            )
            updated_paths.append(audio_path)
        finally:
            temp_target.unlink(missing_ok=True)

    if changed:
        try:
            relative_paths = [
                path.resolve().relative_to(base_root).as_posix()
                for path in updated_paths
            ]
            with SessionLocal() as db:
                task = db.get(Task, task_id)
                if task is not None and relative_paths:
                    task.filepath = relative_paths[0]
                    task.filepaths = json.dumps(relative_paths, ensure_ascii=False)
                    db.commit()
        except Exception:  # noqa: BLE001 路径回写失败不阻断后续识别
            logger.warning("任务 %s 更新转码后 MP3 路径失败", task_id, exc_info=True)

    return updated_paths


def _split_with_ffmpeg(audio_path: Path, work_dir: Path) -> list[Path]:
    """统一先转码为 16kHz 单声道 MP3，再按每 5 分钟切分为标准 MP3 分片。"""
    if not audio_path.exists():
        raise RuntimeError(f"音频文件不存在：{audio_path}")

    ffmpeg_path = _resolve_ffmpeg()
    standard_mp3_path = (
        audio_path
        if audio_path.name.endswith("_std16k.mp3")
        else _transcode_to_standard_mp3(
            audio_path, work_dir / "standard_16k_mono.mp3"
        )
    )
    output_pattern = work_dir / "chunk_%03d.mp3"

    print(
        f"[AUDIO] 开始切片标准 MP3：{standard_mp3_path.name}，"
        f"每段 {CHUNK_SECONDS} 秒，输出目录={work_dir}"
    )

    _run_ffmpeg(
        [
            ffmpeg_path,
            "-i",
            str(standard_mp3_path),
            "-f",
            "segment",
            "-segment_time",
            str(CHUNK_SECONDS),
            "-reset_timestamps",
            "1",
            "-c:a",
            "copy",
            str(output_pattern),
        ]
    )

    chunks = sorted(work_dir.glob("chunk_*.mp3"))
    chunks = [chunk for chunk in chunks if chunk.stat().st_size > 0]

    if not chunks:
        raise RuntimeError("ffmpeg 未生成任何音频切片")

    print(
        f"[AUDIO] 转码切片完成：共 {len(chunks)} 段 "
        f"（{TARGET_SAMPLE_RATE}Hz / 单声道 / MP3）"
    )
    return chunks


def get_asr_pool() -> ThreadPoolExecutor:
    """获取全局共享的 ASR 分片识别线程池（并发数由 ASR_MAX_WORKERS 控制）。"""
    global _ASR_POOL
    with _ASR_POOL_LOCK:
        if _ASR_POOL is None:
            _ASR_POOL = ThreadPoolExecutor(
                max_workers=max(1, settings.ASR_MAX_WORKERS),
                thread_name_prefix="asr-pool",
            )
        return _ASR_POOL


def shutdown_asr_pool() -> None:
    """应用退出时优雅关闭全局 ASR 线程池。"""
    global _ASR_POOL
    with _ASR_POOL_LOCK:
        if _ASR_POOL is not None:
            _ASR_POOL.shutdown(wait=False, cancel_futures=False)
            _ASR_POOL = None


def _compose_transcript_from_chunks(
    chunks_map: dict[str, dict[str, object]],
) -> str:
    """按文件号与切片序号稳定拼接已识别成功的文本。"""
    grouped: dict[int, list[tuple[int, str]]] = {}
    for item in chunks_map.values():
        if not isinstance(item, dict):
            continue
        if item.get("status") != "done":
            continue
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        file_index = int(item.get("file_index") or 0)
        chunk_index = int(item.get("chunk_index") or 0)
        grouped.setdefault(file_index, []).append((chunk_index, text))

    file_sections: list[str] = []
    for file_index in sorted(grouped):
        parts = [
            text
            for _, text in sorted(grouped[file_index], key=lambda pair: pair[0])
        ]
        joined = "\n".join(parts).strip()
        if joined:
            file_sections.append(joined)
    return "\n\n".join(file_sections).strip()


def _load_asr_checkpoint(
    task_id: int,
) -> tuple[str, dict[str, dict[str, object]], bool]:
    """读取任务已落库的 ASR 断点信息，支持失败后跳过已识别分片。"""
    try:
        with SessionLocal() as db:
            task = db.get(Task, task_id)
            if task is None:
                return "", {}, False
            saved_text = (task.transcribed_text or "").strip()
            raw_chunks = task.asr_chunks
    except Exception:  # noqa: BLE001 读取断点失败时从头识别
        logger.warning("任务 %s 读取 ASR 断点失败", task_id, exc_info=True)
        return "", {}, False

    if not raw_chunks:
        return saved_text, {}, False

    try:
        payload = json.loads(raw_chunks)
    except (json.JSONDecodeError, TypeError):
        return saved_text, {}, False

    if not isinstance(payload, dict):
        return saved_text, {}, False

    raw_map = payload.get("chunks")
    chunks_map: dict[str, dict[str, object]] = {}
    if isinstance(raw_map, dict):
        for key, value in raw_map.items():
            if isinstance(key, str) and isinstance(value, dict):
                chunks_map[key] = dict(value)

    completed = bool(payload.get("completed"))
    return saved_text, chunks_map, completed


def _persist_asr_checkpoint(
    task_id: int,
    *,
    chunks_map: dict[str, dict[str, object]],
    total_chunks: int,
    completed: bool = False,
    progress: int | None = None,
    status_message: str | None = None,
) -> str:
    """将最新分片转写结果实时落库（线程安全短事务），防止单点故障丢进度。"""
    merged_text = _compose_transcript_from_chunks(chunks_map)
    done_count = sum(
        1 for item in chunks_map.values() if item.get("status") == "done"
    )
    failed_count = sum(
        1 for item in chunks_map.values() if item.get("status") == "failed"
    )
    payload = {
        "version": 1,
        "completed": completed,
        "total_chunks": total_chunks,
        "done_chunks": done_count,
        "failed_chunks": failed_count,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "chunks": chunks_map,
    }

    with _ASR_DB_LOCK:
        try:
            with SessionLocal() as db:
                task = db.get(Task, task_id)
                if task is None:
                    return merged_text
                task.asr_chunks = json.dumps(payload, ensure_ascii=False)
                if merged_text:
                    task.transcribed_text = merged_text
                if task.status != "cancelled":
                    if progress is not None:
                        task.progress = max(0, min(100, int(progress)))
                    if status_message is not None:
                        task.status_message = status_message[:255]
                db.commit()
        except Exception:  # noqa: BLE001 落库异常记录日志不中断正在进行的识别
            logger.warning("任务 %s 实时写入 ASR 分片失败", task_id, exc_info=True)

    return merged_text


def _collect_transcript_texts(payload: object) -> list[str]:
    """从离线识别结果 JSON 中收集所有 transcript 文本。"""
    if not isinstance(payload, dict):
        return []

    entries = payload.get("transcripts")
    if not isinstance(entries, list):
        return []

    texts: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        text = str(entry.get("text") or "").strip()
        if text:
            texts.append(text)
            continue
        for sentence in entry.get("sentences") or []:
            if not isinstance(sentence, dict):
                continue
            sentence_text = str(sentence.get("text") or "").strip()
            if sentence_text:
                texts.append(sentence_text)
    return texts


def _fetch_transcription_text(url: str) -> list[str]:
    """下载离线识别结果 JSON 并提取文本。"""
    requests_mod = _load_requests()
    response = requests_mod.get(
        url,
        timeout=ASR_RESULT_FETCH_TIMEOUT,
        headers={"Accept": "application/json"},
    )
    response.raise_for_status()
    return _collect_transcript_texts(response.json())


def _extract_batch_transcript(output: object) -> str:
    """兼容 results 内联结果与 transcription_url 两种返回结构。"""
    if not isinstance(output, dict):
        try:
            output = dict(output)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return ""

    results = output.get("results")
    if not isinstance(results, list):
        return ""

    texts: list[str] = []
    seen: set[str] = set()

    def add(values: list[str]) -> None:
        for value in values:
            cleaned = value.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                texts.append(cleaned)

    for item in results:
        if not isinstance(item, dict):
            continue

        inner = item.get("output")
        if not isinstance(inner, dict):
            inner = item

        direct = _collect_transcript_texts(inner)
        if direct:
            add(direct)
            continue

        sub_texts: list[str] = []
        for sub in inner.get("results") or []:
            if isinstance(sub, dict):
                sub_texts.extend(_collect_transcript_texts(sub))
        if sub_texts:
            add(sub_texts)
            continue

        url = inner.get("transcription_url") or item.get(
            "transcription_url"
        )
        if url:
            add(_fetch_transcription_text(str(url)))

    return " ".join(texts)


def _recognize_batch_chunk(
    chunk_path: Path,
    api_key: str,
    index: int,
    total: int,
) -> str:
    """用 paraformer-v2 离线接口识别单个短 WAV 切片。

    离线接口要求 HTTP/HTTPS URL，无法直接读取本地路径；
    这里把本地切片转成 data URI 提交，服务端会自动落盘识别。
    """
    raw = chunk_path.read_bytes()
    if not raw:
        return ""

    mime = "audio/mpeg" if chunk_path.suffix.lower() == ".mp3" else "audio/wav"
    data_uri = f"data:{mime};base64," + base64.b64encode(raw).decode(
        "ascii"
    )
    size_mb = len(raw) / (1024 * 1024)
    print(
        f"[ASR] 第 {index}/{total} 段提交离线识别（{size_mb:.1f}MB）："
        f"{chunk_path.name}"
    )

    dashscope_mod = _load_dashscope()
    client = dashscope_mod.Client(api_key=api_key)
    job = client.audio.asr.transcribe(
        model=ASR_MODEL,
        file_urls=[data_uri],
        parameters={"language_hints": ["zh", "en"]},
        timeout=ASR_BATCH_TIMEOUT,
    )

    status = str(getattr(job, "status", "") or "")
    if status.upper() != "SUCCEEDED":
        code = str(getattr(job, "code", "") or "")
        message = str(getattr(job, "message", "") or "")
        raise RuntimeError(
            f"离线识别任务状态 {status or 'UNKNOWN'}："
            f"{message or '未返回错误信息'}"
            f"（code={code or 'unknown'}）"
        )

    output = getattr(job, "output", None) or {}
    return _extract_batch_transcript(output)


def _recognize_realtime_chunk(
    chunk_path: Path,
    api_key: str,
) -> str:
    """兼容旧配置：使用实时 WebSocket 接口识别本地切片。"""
    dashscope_mod = _load_dashscope()
    client = dashscope_mod.Client(api_key=api_key)
    sentences: list[str] = []
    last_partial = ""

    audio_fmt = "mp3" if chunk_path.suffix.lower() == ".mp3" else "wav"
    for event in client.audio.asr.recognize_file(
        str(chunk_path.resolve()),
        model=ASR_MODEL,
        format=audio_fmt,
        sample_rate=TARGET_SAMPLE_RATE,
        parameters={"language_hints": ["zh", "en"]},
    ):
        payload = event.get("payload") or {}
        sentence = (payload.get("output") or {}).get("sentence") or {}

        text = (sentence.get("text") or "").strip()
        if not text or sentence.get("heartbeat"):
            continue

        if sentence.get("sentence_end"):
            sentences.append(text)
            last_partial = ""
        else:
            last_partial = text

    if not sentences and last_partial:
        sentences.append(last_partial)
    return " ".join(sentences).strip()


def _transcribe_chunk(
    chunk_path: Path,
    api_key: str,
    index: int,
    total: int,
    task_id: int | None = None,
) -> str:
    """识别单个 16kHz WAV 切片；额度/鉴权错误或任务取消立即停止，不做无意义重试。"""
    attempts = max(1, ASR_CHUNK_MAX_RETRIES)
    last_exc: Exception | None = None

    for attempt in range(1, attempts + 1):
        if task_id is not None:
            _check_task_cancelled(task_id)
        print(
            f"[ASR] 第 {index}/{total} 段开始识别（第 {attempt}/{attempts} 次，"
            f"model={ASR_MODEL}）：{chunk_path.name}"
        )

        try:
            if ASR_USE_BATCH:
                transcribed_text = _recognize_batch_chunk(
                    chunk_path,
                    api_key,
                    index,
                    total,
                )
            else:
                transcribed_text = _recognize_realtime_chunk(
                    chunk_path,
                    api_key,
                )
        except (TaskCancelledError, ASRFatalError):
            raise
        except Exception as exc:  # noqa: BLE001 瞬时错误按次数重试
            last_exc = exc
            if task_id is not None:
                _check_task_cancelled(task_id)

            if _is_fatal_asr_error(exc):
                detail = _asr_error_detail(exc)
                message = (
                    f"ASR 额度或鉴权异常：{detail}。"
                    "请检查阿里云百炼账户余额/免费额度与 "
                    "DASHSCOPE_API_KEY 后重试。"
                )
                raise ASRFatalError(message) from exc

            if attempt < attempts:
                delay = min(4.0, 1.0 * (2 ** (attempt - 1)))
                logger.warning(
                    "[ASR] 第 %s/%s 段识别失败（%s），%.1fs 后重试",
                    index,
                    total,
                    exc,
                    delay,
                )
                time.sleep(delay)
                continue
            raise RuntimeError(
                f"第 {index}/{total} 段语音识别失败：{exc}"
            ) from exc

        transcribed_text = (transcribed_text or "").strip()
        if not transcribed_text:
            print(f"[ASR] 第 {index}/{total} 段未识别到有效文本，跳过")
            return ""

        print(
            f"[ASR] 第 {index}/{total} 段识别完成："
            f"{len(transcribed_text)} 个字符"
        )
        return transcribed_text

    assert last_exc is not None
    raise RuntimeError(f"第 {index}/{total} 段语音识别失败：{last_exc}") from last_exc


def _transcribe_chunks(
    chunks: list[Path],
    api_key: str,
    on_progress: Callable[[int, int], None] | None = None,
) -> str:
    """兼容辅助函数：使用全局 8 路分片池并发识别切片并按顺序合并。"""
    total = len(chunks)
    if total == 0:
        raise RuntimeError("音频切分后没有可识别的片段")

    if total == 1:
        text = _transcribe_chunk(chunks[0], api_key, 1, 1)
        if on_progress:
            on_progress(1, 1)
        if not text:
            raise RuntimeError("该音频的所有分段均未识别出有效文本")
        return text

    pool = get_asr_pool()
    print(f"[ASR] 共 {total} 个切片，提交全局 {ASR_MAX_WORKERS} 路分片池并发识别")

    results: dict[int, str] = {}
    done = 0
    future_map = {
        pool.submit(
            _transcribe_chunk, chunk_path, api_key, index, total
        ): index
        for index, chunk_path in enumerate(chunks, start=1)
    }

    for future in as_completed(future_map):
        index = future_map[future]
        done += 1
        if on_progress:
            on_progress(done, total)
        try:
            text = future.result()
        except ASRFatalError:
            raise
        except Exception as exc:  # noqa: BLE001 单段失败不影响其他片段
            logger.exception("[ASR] 第 %s/%s 段识别失败，已跳过", index, total)
            print(f"[ASR] 第 {index}/{total} 段识别失败，已跳过：{exc}")
            continue

        if text:
            results[index] = text

    parts = [results[index] for index in sorted(results)]
    transcribed_text = "\n".join(parts).strip()
    if not transcribed_text:
        raise RuntimeError("该音频的所有分段均未识别出有效文本")

    print(
        f"[ASR] 全部分段识别完成：{total} 段，"
        f"成功 {len(parts)} 段，总计 {len(transcribed_text)} 个字符"
    )
    return transcribed_text


def _transcribe(
    audio_path: Path,
    api_key: str,
    task_id: int,
    on_progress: Callable[[int, int], None] | None = None,
    file_label: str = "",
) -> str:
    """完整单文件音频管道：ffmpeg 转码切片 → 全局分片池识别。"""
    if not audio_path.exists():
        raise RuntimeError(f"音频文件不存在：{audio_path}")

    prefix = f"{file_label} · " if file_label else ""
    _update_task_progress(
        task_id, 8, f"{prefix}正在转码并切片：{audio_path.name}"
    )

    work_dir = Path(tempfile.mkdtemp(prefix=f"classroom_task_{task_id}_"))
    try:
        chunks = _split_with_ffmpeg(audio_path, work_dir)
        _update_task_progress(
            task_id,
            12,
            f"{prefix}已切成 {len(chunks)} 段，开始识别音频…",
        )
        return _transcribe_chunks(chunks, api_key, on_progress)
    finally:
        _cleanup_temp_dir(work_dir)


def _transcribe_files(
    audio_paths: list[Path],
    api_key: str,
    task_id: int,
) -> str:
    """跨文件展平切片 + 全局 8 路并发识别 + 实时落库断点续传。"""
    _check_task_cancelled(task_id)
    saved_text, chunks_map, already_completed = _load_asr_checkpoint(task_id)
    if already_completed and saved_text:
        print(
            f"[ASR] 任务 {task_id} 命中已落库完整转写（{len(saved_text)} 字符），"
            "跳过转码与识别直接进入下一阶段"
        )
        _update_task_progress(
            task_id,
            50,
            "已复用落库转写文本，跳过重复识别…",
        )
        return saved_text

    audio_paths = _ensure_standard_mp3_in_uploads(task_id, audio_paths)
    total_files = len(audio_paths)
    errors: list[str] = []
    print(
        f"[BATCH] 任务 {task_id} 开始处理，共 {total_files} 个音频文件；"
        f"ASR 模型={ASR_MODEL}"
        f"（{'离线文件识别' if ASR_USE_BATCH else '实时流式识别'}）"
    )

    temp_dirs: list[Path] = []
    try:
        # 先对所有音频完成切片，再统一投入全局分片池实现跨文件并发
        chunk_specs: list[tuple[str, int, int, str, Path]] = []
        for file_index, audio_path in enumerate(audio_paths, start=1):
            _check_task_cancelled(task_id)
            label = (
                f"第 {file_index}/{total_files} 个文件 · "
                if total_files > 1
                else ""
            )
            _update_task_progress(
                task_id,
                6 + int(6 * (file_index - 1) / max(1, total_files)),
                f"{label}正在转码并切片：{audio_path.name}",
            )
            work_dir = Path(
                tempfile.mkdtemp(
                    prefix=f"classroom_task_{task_id}_f{file_index}_"
                )
            )
            temp_dirs.append(work_dir)
            try:
                chunks = _split_with_ffmpeg(audio_path, work_dir)
            except Exception as exc:  # noqa: BLE001 单文件转码失败不影响其余音频
                _cleanup_temp_dir(work_dir)
                temp_dirs.remove(work_dir)
                errors.append(str(exc))
                logger.exception(
                    "[BATCH] 第 %s/%s 个音频切片失败，已跳过",
                    file_index,
                    total_files,
                )
                print(
                    f"[BATCH] 第 {file_index}/{total_files} 个音频切片失败，已跳过：{exc}"
                )
                continue

            for chunk_index, chunk_path in enumerate(chunks, start=1):
                chunk_key = f"{file_index:03d}_{chunk_index:04d}"
                chunk_specs.append(
                    (
                        chunk_key,
                        file_index,
                        chunk_index,
                        audio_path.name,
                        chunk_path,
                    )
                )

        total_chunks = len(chunk_specs)
        if total_chunks == 0:
            if errors:
                raise RuntimeError(
                    "所有音频文件均未能完成转码切片，任务失败；"
                    f"首个错误：{errors[0]}"
                )
            raise RuntimeError("音频切分后没有可识别的片段")

        # 初始化或复用断点记录
        pending_specs: list[tuple[int, str, int, int, str, Path]] = []
        completed_count = 0
        for seq, (
            chunk_key,
            file_index,
            chunk_index,
            filename,
            chunk_path,
        ) in enumerate(chunk_specs, start=1):
            existing = chunks_map.get(chunk_key)
            if (
                existing
                and existing.get("status") == "done"
                and str(existing.get("text") or "").strip()
            ):
                completed_count += 1
                continue

            chunks_map[chunk_key] = {
                "file_index": file_index,
                "chunk_index": chunk_index,
                "filename": filename,
                "status": "pending",
                "text": "",
                "error": "",
                "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            }
            pending_specs.append(
                (seq, chunk_key, file_index, chunk_index, filename, chunk_path)
            )

        resumed_note = (
            f"（复用断点 {completed_count} 段）" if completed_count > 0 else ""
        )
        _persist_asr_checkpoint(
            task_id,
            chunks_map=chunks_map,
            total_chunks=total_chunks,
            completed=False,
            progress=12 + int(38 * completed_count / total_chunks),
            status_message=(
                f"共 {total_chunks} 个音频分片{resumed_note}，"
                f"启动 {min(ASR_MAX_WORKERS, max(1, len(pending_specs)))} 路并发识别…"
            ),
        )

        if pending_specs:
            _check_task_cancelled(task_id)
            pool = get_asr_pool()
            print(
                f"[ASR] 任务 {task_id} 提交 {len(pending_specs)}/{total_chunks} 个分片"
                f"至全局 {ASR_MAX_WORKERS} 路并发池{resumed_note}"
            )
            future_map = {
                pool.submit(
                    _transcribe_chunk,
                    chunk_path,
                    api_key,
                    seq,
                    total_chunks,
                    task_id,
                ): (chunk_key, file_index, chunk_index, filename)
                for (
                    seq,
                    chunk_key,
                    file_index,
                    chunk_index,
                    filename,
                    chunk_path,
                ) in pending_specs
            }

            processed_count = completed_count
            for future in as_completed(future_map):
                if is_task_cancelled(task_id):
                    for pending_future in future_map:
                        pending_future.cancel()
                    raise TaskCancelledError("任务已由用户取消")

                chunk_key, file_index, chunk_index, filename = future_map[
                    future
                ]
                processed_count += 1
                now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

                try:
                    text = future.result()
                    if text.strip():
                        chunks_map[chunk_key] = {
                            "file_index": file_index,
                            "chunk_index": chunk_index,
                            "filename": filename,
                            "status": "done",
                            "text": text.strip(),
                            "error": "",
                            "updated_at": now_iso,
                        }
                    else:
                        chunks_map[chunk_key] = {
                            "file_index": file_index,
                            "chunk_index": chunk_index,
                            "filename": filename,
                            "status": "done",
                            "text": "",
                            "error": "",
                            "updated_at": now_iso,
                        }
                except (TaskCancelledError, ASRFatalError):
                    for pending_future in future_map:
                        pending_future.cancel()
                    raise
                except Exception as exc:  # noqa: BLE001 单片失败落库标记，保留断点
                    errors.append(str(exc))
                    logger.exception(
                        "[ASR] 分片 %s 识别失败，已落库标记待重试", chunk_key
                    )
                    chunks_map[chunk_key] = {
                        "file_index": file_index,
                        "chunk_index": chunk_index,
                        "filename": filename,
                        "status": "failed",
                        "text": "",
                        "error": str(exc)[:300],
                        "updated_at": now_iso,
                    }

                percent = 12 + int(38 * processed_count / total_chunks)
                _persist_asr_checkpoint(
                    task_id,
                    chunks_map=chunks_map,
                    total_chunks=total_chunks,
                    completed=False,
                    progress=percent,
                    status_message=(
                        f"正在并发识别音频（{processed_count}/{total_chunks} 段，已实时存档）…"
                    ),
                )
    finally:
        for temp_dir in temp_dirs:
            _cleanup_temp_dir(temp_dir)

    final_text = _compose_transcript_from_chunks(chunks_map)
    if not final_text:
        if errors:
            raise RuntimeError(
                "所有音频分片均未识别出有效文本，任务失败；"
                f"首个错误：{errors[0]}"
            )
        raise RuntimeError("所有音频分片均未识别出有效文本，任务失败")

    has_failed = any(
        item.get("status") == "failed" for item in chunks_map.values()
    )
    _persist_asr_checkpoint(
        task_id,
        chunks_map=chunks_map,
        total_chunks=total_chunks,
        completed=not has_failed,
        progress=50,
        status_message="音频识别完成并已持久化存档",
    )

    done_with_text = sum(
        1
        for item in chunks_map.values()
        if item.get("status") == "done" and str(item.get("text") or "").strip()
    )
    print(
        f"[BATCH] 音频并发识别合并完成：有效分片 {done_with_text}/{total_chunks}，"
        f"总计 {len(final_text)} 个字符"
    )
    return final_text


def _call_llm(
    transcribed_text: str,
    subject: str,
    ppt_context: str,
    image_context: str = "",
    *,
    on_progress: Callable[[int, str], None] | None = None,
    check_cancelled: Callable[[], None] | None = None,
) -> str:
    chunks = plan_transcript_chunks(
        transcribed_text,
        ppt_text=ppt_context,
        image_notes=image_context,
    )
    print(
        f"[LLM] 开始生成知识框架：subject={subject}, "
        f"ppt_chars={len(ppt_context)}, "
        f"transcript_chars={len(transcribed_text)}, "
        f"chunks={len(chunks)}"
    )

    if len(chunks) == 1:
        chunk = chunks[0]
        content = llm_complete(
            prompt=_build_prompt(
                subject,
                ppt_context,
                transcribed_text,
                image_context,
                chunk=chunk,
            ),
            temperature=0.3,
            max_tokens=STORYBOARD_STANDARD_MAX_TOKENS,
            timeout=settings.LLM_TIMEOUT,
            scene="generate_note",
        )
        if not content.strip():
            raise RuntimeError("大模型返回内容为空")
        print(f"[LLM] 知识框架生成完成：{len(content)} 个字符")
        return content

    # 超长课堂：按自然句界顺序分批整理，零静默截断，单批失败不毁掉整节课笔记
    note_sections: list[str] = []
    failed_chunks: list[int] = []
    for chunk in chunks:
        if check_cancelled is not None:
            check_cancelled()
        if on_progress is not None:
            pct = 62 + int(((chunk.index - 1) / chunk.total_chunks) * 16)
            on_progress(
                pct,
                f"AI 正在分批深度备课（第 {chunk.index}/{chunk.total_chunks} 段）…",
            )
        try:
            piece = llm_complete(
                prompt=_build_prompt(
                    subject,
                    ppt_context,
                    chunk.text,
                    image_context,
                    chunk=chunk,
                ),
                temperature=0.3,
                max_tokens=NOTE_CHUNK_MAX_TOKENS,
                timeout=settings.LLM_TIMEOUT,
                scene=f"generate_note_chunk_{chunk.index}",
            ).strip()
            if not piece:
                raise RuntimeError("大模型返回分块笔记为空")
            note_sections.append(piece)
        except TaskCancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 单批失败记录告警并保留其余分块
            failed_chunks.append(chunk.index)
            logger.warning(
                "[LLM] 长课笔记第 %d/%d 分块生成失败，已跳过并保留其余分块：%s",
                chunk.index,
                chunk.total_chunks,
                exc,
            )

    if not note_sections:
        raise RuntimeError("长课笔记全部分块均生成失败")

    merged_content = "\n\n---\n\n".join(note_sections)
    print(
        f"[LLM] 超长课知识框架分批完成：{len(note_sections)}/{len(chunks)} 块成功"
        f"（失败={failed_chunks}），共 {len(merged_content)} 个字符"
    )
    return merged_content


def _strip_markdown(markdown: str) -> str:
    """把 Markdown / LaTeX 片段转成适合 TTS 朗读的纯文本。"""
    return clean_text_for_tts(markdown)


SPEECH_MIN_MEANINGFUL_CHARS = 8
MEANINGFUL_CHAR_PATTERN = re.compile(r"[0-9A-Za-z\u4e00-\u9fff]")
TITLE_ONLY_PATTERN = re.compile(
    r"^(?:"
    r"第[一二三四五六七八九十百零0-9]+[章节讲课部分节].{0,24}"
    r"|(?:[A-Za-z0-9\u4e00-\u9fff·\-—\s]{0,24})?"
    r"(?:复习笔记|课堂笔记|学习笔记|课程总结|课堂总结|内容总结|本节小结|本章小结|"
    r"课程介绍|章节介绍|知识框架|学习目标|课程导学|今日主题|目录|大纲)"
    r"(?:[：:\-—\s]*[A-Za-z0-9\u4e00-\u9fff·\-—\s]{0,24})?"
    r")$"
)
PURE_TOPIC_TITLE_PATTERN = re.compile(
    r"^(?:第[一二三四五六七八九十百0-9]+[章节讲课]\s*[:：\-—·]?\s*)?"
    r"[A-Za-z0-9\u4e00-\u9fff·\s]{2,18}$"
)
BOARD_FACT_SIGNAL_PATTERN = re.compile(
    r"[=:：+\-*/<>→⇒↔(){}\[\];]|"
    r"(?:定义|公式|定理|结论|注意|易错|步骤|本质|原理|条件|时间复杂度|空间复杂度|返回值)"
)
META_ONLY_PATTERN = re.compile(
    r"^.{0,8}(?:整理自|整理于|来源[:：]|本文档由|本笔记由|"
    r"根据.{0,6}录音).{0,50}$"
)


def _is_title_only_board(board_plain: str) -> bool:
    """判断板书片段是否仅为纯章节标题或空洞主题词，不含公式/代码/定义。"""
    compact = re.sub(r"\s+", "", board_plain or "").strip("`#*-—_·:：")
    if not compact:
        return True
    if TITLE_ONLY_PATTERN.match(compact) or META_ONLY_PATTERN.match(compact):
        return True
    if (
        len(compact) <= 14
        and not BOARD_FACT_SIGNAL_PATTERN.search(board_plain or "")
        and re.match(
            r"^(?:第[一二三四五六七八九十百0-9]+[章节讲课]|"
            r"[\u4e00-\u9fffA-Za-z0-9]+(?:与|和|及|的)"
            r"[\u4e00-\u9fffA-Za-z0-9]+)$",
            compact,
        )
    ):
        return True
    return False


def _is_meaningful_speech(text: str) -> bool:
    """过滤纯符号、纯标题、整理说明等不能作为讲解内容的文本。"""
    compact = re.sub(r"\s+", "", text or "")
    if (
        len(MEANINGFUL_CHAR_PATTERN.findall(compact))
        < SPEECH_MIN_MEANINGFUL_CHARS
    ):
        return False

    probe = compact.strip("`#*-—_·:：")
    if not probe:
        return False

    if TITLE_ONLY_PATTERN.match(probe) or META_ONLY_PATTERN.match(probe):
        return False
    if (
        len(probe) <= 18
        and PURE_TOPIC_TITLE_PATTERN.match(probe)
        and not re.search(r"[，。！？；=]", text or "")
    ):
        return False
    return True


def _fallback_storyboard(
    note_markdown: str,
    *,
    max_segments: int = STORYBOARD_MAX_TOTAL_SEGMENTS,
) -> list[dict[str, object]]:
    """分镜生成失败时，按笔记自然段切分兜底并附带关键字节拍，保证直播仍可播放。"""
    raw_segments = [
        segment.strip()
        for segment in re.split(r"\n{2,}", note_markdown.strip())
        if segment.strip()
    ]

    storyboard: list[dict[str, object]] = []
    for segment in raw_segments:
        if segment.lstrip().startswith("#") and "\n" not in segment:
            continue
        speech_text = _strip_markdown(segment)
        if not speech_text or not _is_meaningful_speech(speech_text):
            continue
        beats = _synthesize_beats_from_legacy(speech_text, segment)
        html_code = _render_beats_to_html(beats, "reveal-beat") if beats else ""
        storyboard.append(
            {
                "segment_id": len(storyboard) + 1,
                "speech_intro": speech_text[:800],
                "html_code": html_code,
                "animation_trigger": "reveal-beat",
                "beats": beats,
                "ppt_page": None,
                "highlight_lines": [],
                "actions": _build_segment_actions(
                    speech_text[:800], "reveal-beat", [], None
                ),
                "quiz": None,
            }
        )
        if len(storyboard) >= max_segments:
            break
    return storyboard


def _build_storyboard_prompt(
    subject: str,
    ppt_context: str,
    transcribed_text: str,
    note_markdown: str,
    retry_note: str = "",
    weak_points: list[dict[str, object]] | None = None,
    image_context: str = "",
    *,
    chunk: TranscriptChunk | None = None,
    previous_topics: list[str] | None = None,
) -> str:
    if chunk is not None:
        min_segments = chunk.min_segments
        max_segments = chunk.max_segments
        target_chars = chunk.target_speech_chars
        tier = chunk.tier
        ppt_text = chunk.ppt_slice or "（未提供 PPT 课件）"
        image_text = chunk.image_slice or "（未提供补充图片）"
        transcript_text = chunk.text
        note_text = slice_aux_text_for_chunk(
            note_markdown,
            chunk.index - 1,
            chunk.total_chunks,
            single_limit=12000,
            full_repeat_limit=3000,
            chunk_limit=5000,
        ) or "（以本段录音逐字稿为准）"
    else:
        clean_transcript = transcribed_text.strip()
        effective_len = (
            len(clean_transcript)
            if clean_transcript
            else len((ppt_context or "").strip()) + len((image_context or "").strip())
        )
        min_segments, max_segments = recommend_segment_range(effective_len)
        tier = (
            "short"
            if effective_len < SHORT_TRANSCRIPT_MAX_CHARS
            else ("medium" if effective_len <= LONG_TRANSCRIPT_THRESHOLD else "long")
        )
        target_chars = (
            (max(60, min_segments * 70), max(220, max_segments * 170))
            if tier == "short"
            else (max(240, min_segments * 95), max(600, max_segments * 190))
        )
        ppt_text = (ppt_context or "（未提供 PPT 课件）").strip()[:12000]
        image_text = (
            image_context.strip()[:10000]
            if image_context
            else "（未提供补充图片）"
        )
        transcript_text = clean_transcript
        note_text = note_markdown.strip()[:12000] or "（以本段录音逐字稿为准）"

    retry_part = f"\n{retry_note}\n" if retry_note else ""

    weak_text = ""
    allow_weak_points = chunk is None or chunk.index == 1
    if weak_points and allow_weak_points:
        lines = []
        for index, item in enumerate(weak_points[:6], start=1):
            question = str(item.get("question") or "").strip()
            topic = str(item.get("topic") or "").strip()
            if not question:
                continue
            suffix = f"（薄弱点：{topic}）" if topic else ""
            lines.append(f"{index}. {question}{suffix}")
        if lines:
            weak_text = (
                "\n## 学生历史薄弱点\n"
                + "\n".join(lines)
                + "\n要求：如果这些薄弱点与本次课程内容相关，"
                "第一段 speech_intro 必须自然地做一句复习引入，"
                "例如「上次你对递归还有些疑惑，我们今天先把这一块补上」，"
                "不要生硬罗列，也不要虚构无关内容；"
                "如果完全不相关，不要强行提及。\n\n"
            )

    if chunk is not None and chunk.is_chunked:
        scope_guidance = (
            f"当前正在处理超长课堂的第 {chunk.index}/{chunk.total_chunks} 个时间片段。"
            f"请按本片段真实知识点边界动态拆分并输出 {min_segments} 到 {max_segments} 个分镜"
            f"（本批总口播参考 {target_chars[0]} 到 {target_chars[1]} 字），"
            "完整保留本片段里的每一个核心定义、公式推导、例题与易错细节，绝不可压扁成空洞大标题。"
        )
        quiz_guidance = (
            "可选，本片段最多配 0 到 1 道紧扣本片段真实考点的单选题（无明确考点可全填 null）。"
        )
    elif tier == "short":
        scope_guidance = (
            f"本次录音篇幅较短，请严格按录音中真实讲到的知识点拆分为 {min_segments} 到 {max_segments} 个分镜"
            f"（总口播参考 {target_chars[0]} 到 {target_chars[1]} 字）。"
            "信息不足宁少勿凑：若录音只讲透了 1 个核心点，就只输出 1 页分镜，严禁为了凑页数强行拆分或扩写录音未讲过的内容。"
        )
        quiz_guidance = (
            "可选，短录音配 0 到 1 道紧扣录音原话考点的单选题（若无适合出题的实操点则全部填 null，切勿硬凑）。"
        )
    else:
        scope_guidance = (
            f"请按本节课逐字稿真实知识点边界动态输出 {min_segments} 到 {max_segments} 个分镜"
            f"（所有 speech_intro 合计参考 {target_chars[0]} 到 {target_chars[1]} 字），"
            "既不漏掉任何公式、代码、例题或推导环节，也不拆分空洞废话凑页数。"
        )
        quiz_guidance = (
            "可选，全课共配 1 到 2 道紧扣真实考点的单选题（其余分镜填 null）。"
        )

    continuity_section = ""
    if chunk is not None and chunk.is_chunked:
        parts: list[str] = []
        if chunk.overlap_prefix:
            parts.append(
                "## 上一段末尾衔接（仅作上下文参考，切勿重复生成已讲分镜）\n"
                f"{chunk.overlap_prefix}"
            )
        if previous_topics:
            topic_lines = "\n".join(f"- {topic}" for topic in previous_topics)
            parts.append(
                "## 前序分块已生成分镜主题（仅作上下文参考，严禁重复制作相同页）\n"
                f"{topic_lines}"
            )
        if parts:
            continuity_section = "\n\n".join(parts) + "\n\n"

    return (
        f"{TEACHER_AUTHOR}\n\n"
        "你是逻辑严谨、忠实还原课堂干货的李老师。"
        f"现在为 {subject} 准备 1v1 互动教学分镜（用于边讲边凭关键词瞬间出板书）。\n"
        f"{scope_guidance}\n"
        f"{retry_part}"
        "【逐字稿事实锚定与质量红线（Transcript-Grounded，违反即废稿）】\n"
        "1. 严格依据下方录音逐字稿（以及用户上传的 PPT 课件、板书/习题图片）中的真实内容整理：每一页讲稿与板书都必须直接整合老师原话中的观点、定义、推导步骤、公式、代码、例题与易错提醒。\n"
        "2. 严禁脱离录音逐字稿凭大标题自行编造课本套话、虚构未讲过的定理/例题或强行套用标准教材框架；信息不足宁少勿凑，信息密集绝不漏点。\n"
        "3. 自动过滤录音中的闲聊、喝水打岔、点名寒暄、设备调试等无关口水话，但绝不可为了图省事删减真实的例题演算、推导过程或关键细节。\n"
        "4. 绝对禁止生成纯标题页或章节封面页（如「第一章」「函数与递归」「本节大纲」「今日主题」），第 1 个分镜必须直接切入第一个实质知识点。\n"
        "5. 板书只能写干货定义、公式、核心代码与关键步骤（如「指针 = 内存地址」「int *p = &a;」），严禁在板书里写寒暄或废话；若补充图片里有黑板题、练习题或图表，优先围绕题目已知条件和关键公式设计分镜。\n\n"
        "【输出 JSON 格式（不需要手写大段 CSS，系统会自动渲染板书）】\n"
        "1. 只输出一个 JSON 数组，不要输出解释文字，不要使用 ```json 代码围栏。\n"
        f"2. 数组包含 {min_segments} 到 {max_segments} 个分镜（随本段真实知识点数量弹性浮动，宁少勿凑、密不漏点）。\n"
        "3. 每个分镜只包含以下字段：\n"
        '   - "segment_id"：整数，从 1 开始递增；\n'
        '   - "speech_intro"：本分镜精炼口播（80 到 220 字），直接讲录音里的定义、公式、代码推导、例题或易错点，禁止念章节标题，禁止重复「这个问题问得不错」，无 Markdown/LaTeX/括号；\n'
        '   - "beats"：【核心必填·关键字触发板书数组】把本分镜拆成 2 到 4 个干货节拍（口播说到某个词，对应干货板书瞬间写到黑板上），每条对象含：\n'
        '       · "speech_text"：该节拍口播原话（18 到 55 字纯口语，无 Markdown）；\n'
        '       · "board_html"：极简干货板书 HTML 片段（只放定义/公式/核心代码，可用 <mark>、<code>、<strong>，可选给元素加 data-fx="draw|flow|focus|underline|count"，严禁废话、严禁纯标题、严禁 <style>），例如 "<div class=\'board-item\'>指针 = <mark>内存地址</mark></div>"；\n'
        '       · "trigger_keywords"：2 到 4 个触发关键词或同义词数组（至少 1 个词必须在上面 speech_text 中原样出现！），例如 ["指针", "内存地址", "本质"]。同一分镜内不同 beat 的 trigger_keywords 必须互不重叠；\n'
        '       · "kind"：只能是 "concept"、"formula"、"code"、"warning"、"step" 之一；\n'
        '   - "ppt_page"：可选整数，对应 PPT「## 第 N 页」则填页码，否则填 null；\n'
        f'   - "quiz"：{quiz_guidance}请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。格式为：\n'
        '       · "question"：题干，25 到 100 字（保留 *、& 等代码符号）；\n'
        '       · "options"：4 个纯文本选项数组（不带 A/B/C/D 前缀，保留 *、& 等代码符号）；\n'
        '       · "correct_answer"："A"、"B"、"C"、"D" 之一；\n'
        '       · "explanation_correct"：答对极简肯定，不超过 15 个字（如「漂亮！就是这个思路。」「完全正确，咱们继续。」），严禁长篇大论；\n'
        '       · "explanation_wrong"：答错大白话点破错因，50 到 85 字；\n'
        '       · "explanation_guess"：蒙对幽默简评，40 到 80 字。\n\n'
        f"{weak_text}"
        f"{continuity_section}"
        f"## 录音逐字稿（核心事实依据）\n{transcript_text}\n\n"
        f"## 对应课堂笔记参考\n{note_text}\n\n"
        f"## PPT 课件对应页\n{ppt_text}\n\n"
        f"## 学生补充图片内容\n{image_text}\n"
    )


def _recover_truncated_json_objects(text: str) -> list[object]:
    """当长分镜 JSON 数组被截断缺少结尾 ] 时，抢救所有已完整闭合的顶层对象。"""
    decoder = json.JSONDecoder()
    recovered: list[object] = []
    idx = text.find("[")
    if idx == -1:
        return []
    pos = idx + 1
    length = len(text)
    while pos < length:
        while pos < length and text[pos] in " \t\r\n,":
            pos += 1
        if pos >= length or text[pos] == "]":
            break
        if text[pos] != "{":
            next_brace = text.find("{", pos)
            if next_brace == -1:
                break
            pos = next_brace
        try:
            obj, end_pos = decoder.raw_decode(text, pos)
        except json.JSONDecodeError:
            break
        if isinstance(obj, dict):
            recovered.append(obj)
        pos = end_pos
    return recovered


def _extract_json_array(raw: str) -> list[object]:
    """从模型输出中提取 JSON 数组，兼容代码围栏、前后文字及半截输出抢救。"""
    text = raw.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    start = text.find("[")
    if start == -1:
        raise ValueError("模型输出中未找到 JSON 数组")

    end = text.rfind("]")
    if end > start:
        try:
            data = json.loads(text[start : end + 1])
            if isinstance(data, list):
                return data
        except json.JSONDecodeError:
            pass

    recovered = _recover_truncated_json_objects(text[start:])
    if recovered:
        logger.warning(
            "[STORYBOARD] 检测到模型 JSON 数组截断或语法异常，已抢救 %d 个完整分镜对象",
            len(recovered),
        )
        return recovered

    raise ValueError("分镜脚本 JSON 解析失败且无可抢救对象")


def _parse_highlight_lines(raw: object) -> list[int]:
    """解析行号数组，过滤非法值并去重。"""
    if not isinstance(raw, list):
        return []

    lines: list[int] = []
    for value in raw:
        if isinstance(value, bool):
            continue
        if isinstance(value, int):
            line = value
        elif isinstance(value, str) and value.strip().isdigit():
            line = int(value.strip())
        else:
            continue
        if 0 < line <= 200:
            lines.append(line)

    return sorted(set(lines))[:20]


def _normalize_steps(raw_steps: object) -> list[dict[str, object]]:
    """清洗 step_by_step，保证每一步都有可朗读的讲稿。"""
    if not isinstance(raw_steps, list):
        return []

    steps: list[dict[str, object]] = []
    for item in raw_steps:
        if not isinstance(item, dict):
            continue

        speech_text = _strip_markdown(str(item.get("speech_text") or ""))
        if not speech_text or not _is_meaningful_speech(speech_text):
            continue

        steps.append(
            {
                "board_highlight": str(
                    item.get("board_highlight") or ""
                ).strip()[:120],
                "highlight_lines": _parse_highlight_lines(
                    item.get("highlight_lines")
                ),
                "speech_text": speech_text[:800],
            }
        )

    return steps


BEAT_KINDS = {"concept", "formula", "code", "warning", "step"}
STOP_KEYWORDS = {
    "这个",
    "那个",
    "就是",
    "其实",
    "一块",
    "一个",
    "我们",
    "大家",
    "可以",
    "怎么",
    "什么",
    "这里",
    "那里",
    "如果",
    "因为",
    "所以",
    "但是",
    "然后",
    "因此",
    "比如",
    "例如",
}


def _clean_quiz_display_text(raw: object) -> str:
    """清洗题干与选项文本：完整保留 *、&、->、[]、{} 等代码与数学符号。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    text = re.sub(r"^```[A-Za-z0-9_+-]*\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    # 仅移除外层 HTML 标签，绝不破坏 *p、&a、a->b 等代码符号
    text = re.sub(r"</?(?:div|p|span|br|b|strong|i|em|code)\b[^>]*>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _sanitize_board_item_html(raw: object) -> str:
    """清洗极简板书项 HTML：移除脚本/样式/事件处理器，保留 <mark>/<code>/<strong> 等轻量排版标签。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    cleaned = SCRIPT_TAG_PATTERN.sub("", text)
    cleaned = re.sub(
        r"<(?:style|iframe|object|embed)\b[^>]*>[\s\S]*?</(?:style|iframe|object|embed)>",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"<(?:style|iframe|object|embed)\b[^>]*/?>",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = EVENT_HANDLER_PATTERN.sub("", cleaned)
    cleaned = JAVASCRIPT_URL_PATTERN.sub("", cleaned).strip()
    if not cleaned:
        return ""
    if "<" not in cleaned:
        return f'<div class="board-item">{html.escape(cleaned[:120])}</div>'
    return cleaned[:600]


def _extract_fallback_keywords(board_text: str, speech_text: str) -> list[str]:
    """当大模型未提供 trigger_keywords 时，从板书与口播文本自动抽取兜底关键词。"""
    candidates: list[str] = []
    seen: set[str] = set()
    for source in (board_text, speech_text):
        for token in re.findall(
            r"[A-Za-z_][A-Za-z0-9_*&.\->]*|[\u4e00-\u9fff]{2,8}", source or ""
        ):
            kw = token.strip()
            if len(kw) < 2 or len(kw) > 16 or kw in STOP_KEYWORDS:
                continue
            low = kw.lower()
            if low in seen:
                continue
            seen.add(low)
            candidates.append(kw)
            if len(candidates) >= 4:
                return candidates
    return candidates


def _normalize_trigger_keywords(
    raw: object,
    board_text: str,
    speech_text: str,
) -> list[str]:
    """清洗关键词/同义词数组，并确保至少有一个词真实出现在口播中。"""
    keywords: list[str] = []
    seen: set[str] = set()
    if isinstance(raw, list):
        for item in raw:
            kw = str(item or "").strip()
            if not kw or len(kw) > 24 or kw in STOP_KEYWORDS:
                continue
            low = kw.lower()
            if low in seen:
                continue
            seen.add(low)
            keywords.append(kw)
            if len(keywords) >= 6:
                break

    speech_lower = (speech_text or "").lower()
    has_direct_hit = bool(
        speech_lower and any(kw.lower() in speech_lower for kw in keywords)
    )
    if not keywords or not has_direct_hit:
        for fallback_kw in _extract_fallback_keywords(speech_text, board_text):
            low = fallback_kw.lower()
            if low in seen:
                continue
            seen.add(low)
            keywords.append(fallback_kw)
            if speech_lower and low in speech_lower:
                break
            if len(keywords) >= 6:
                break

    return keywords or _extract_fallback_keywords(board_text, speech_text)


def _synthesize_beats_from_legacy(
    speech_text: str,
    board_source: str,
) -> list[dict[str, object]]:
    """当模型未输出 beats 时，把旧版口播与板书拆成带真实触发关键词的节拍数组。"""
    clean_speech = _strip_markdown(
        HTML_TAG_PATTERN.sub(" ", speech_text or "")
    ).strip()
    plain_board = _clean_quiz_display_text(
        HTML_TAG_PATTERN.sub("\n", board_source or "")
    )
    board_lines = [
        line.strip(" \t•·-*#")
        for line in re.split(r"[\n;；]+", plain_board)
        if line.strip(" \t•·-*#")
        and not _is_title_only_board(line.strip(" \t•·-*#"))
    ][:4]
    speech_parts = [
        part.strip()
        for part in re.split(r"(?<=[。！？!?；;])", clean_speech)
        if part.strip()
    ]

    if not board_lines and clean_speech:
        fallback_line = clean_speech[:48]
        if not _is_title_only_board(fallback_line):
            board_lines = [fallback_line]

    beats: list[dict[str, object]] = []
    for idx, line in enumerate(board_lines):
        if idx < len(speech_parts):
            beat_speech = speech_parts[idx]
        elif clean_speech:
            beat_speech = clean_speech[:120]
        else:
            beat_speech = line
        keywords = _normalize_trigger_keywords([], line, beat_speech)
        if not keywords and not beat_speech:
            continue
        beats.append(
            {
                "id": f"beat-{len(beats) + 1}",
                "speech_text": beat_speech[:220],
                "speech": beat_speech[:220],
                "board_html": _sanitize_board_item_html(line),
                "board": line[:100],
                "trigger_keywords": keywords,
                "kind": "code"
                if re.search(r"[=;{}()]", line)
                else "concept",
            }
        )
    return beats


def _normalize_beats(raw_beats: object) -> list[dict[str, object]]:
    """清洗基于关键字触发的板书节拍数组，过滤纯标题与废话条目。"""
    if not isinstance(raw_beats, list):
        return []

    beats: list[dict[str, object]] = []
    for item in raw_beats:
        if not isinstance(item, dict):
            continue

        raw_speech = item.get("speech_text") or item.get("speech") or ""
        speech_raw = HTML_TAG_PATTERN.sub(" ", str(raw_speech))
        speech_text = _strip_markdown(speech_raw)[:220]

        raw_html = item.get("board_html") or ""
        raw_board = item.get("board") or ""
        board_html = _sanitize_board_item_html(raw_html or raw_board)
        if not board_html:
            continue

        board_plain = _clean_quiz_display_text(
            HTML_TAG_PATTERN.sub(" ", board_html)
        )[:100]
        if not board_plain:
            board_plain = _clean_quiz_display_text(raw_board)[:100]
        if not board_plain or _is_title_only_board(board_plain):
            continue

        trigger_keywords = _normalize_trigger_keywords(
            item.get("trigger_keywords"),
            board_plain,
            speech_text,
        )
        if not speech_text and not trigger_keywords:
            continue

        kind = str(item.get("kind") or "concept").strip().lower()
        if kind not in BEAT_KINDS:
            kind = "concept"

        beat_id = f"beat-{len(beats) + 1}"
        beats.append(
            {
                "id": beat_id,
                "speech_text": speech_text,
                "speech": speech_text,
                "board_html": board_html,
                "board": board_plain,
                "trigger_keywords": trigger_keywords,
                "kind": kind,
            }
        )
        if len(beats) >= 6:
            break
    return beats


def _render_beats_to_html(
    beats: list[dict[str, object]],
    trigger: str = "reveal-beat",
) -> str:
    """将 beats 渲染为干净疏朗的自包含 HTML 快照（兼顾收藏回放与零语法错误）。"""
    safe_trigger = TRIGGER_UNSAFE_PATTERN.sub("", trigger or "reveal-beat") or "reveal-beat"
    kind_badges = {
        "concept": "核心概念",
        "formula": "关键公式",
        "code": "代码示例",
        "warning": "易错避坑",
        "step": "推导步骤",
    }
    cards: list[str] = []
    for idx, beat in enumerate(beats):
        kind = str(beat.get("kind") or "concept")
        badge = kind_badges.get(kind, "重点")
        item_html = str(beat.get("board_html") or "").strip()
        if not item_html:
            item_html = html.escape(str(beat.get("board") or ""))
        is_code = kind in {"code", "formula"}
        border = "#f3c969" if kind in {"warning", "concept", "formula"} else "rgba(255,255,255,0.18)"
        font_family = "Cascadia Code,Consolas,monospace" if is_code else "inherit"
        cards.append(
            f'<div class="{safe_trigger}" style="--i:{idx};opacity:0;'
            f'border-left:3px solid {border};background:rgba(255,255,255,0.03);'
            f'padding:14px 18px;border-radius:10px;">'
            f'<div style="font-size:12px;color:#94a3b8;margin-bottom:6px;letter-spacing:0.08em;">'
            f'{html.escape(badge)}</div>'
            f'<div style="font-size:20px;line-height:1.5;color:#f4f4f5;font-family:{font_family};">'
            f'{item_html}</div></div>'
        )
    return (
        f'<style>.{safe_trigger}{{opacity:0;transform:translateY(8px);}}'
        f'.{safe_trigger}.is-active{{animation:beatIn .45s ease forwards;'
        f'animation-delay:calc(var(--i) * 110ms);}}'
        f'@keyframes beatIn{{from{{opacity:0;transform:translateY(8px);}}'
        f'to{{opacity:1;transform:none;}}}}'
        f'mark{{background:rgba(243,201,105,0.22);color:#fde68a;padding:1px 6px;border-radius:4px;}}</style>'
        f'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));'
        f'gap:18px;padding:12px 4px;">{"".join(cards)}</div>'
    )


def _normalize_quiz(raw: object) -> dict[str, object] | None:
    """清洗随堂测验，完整保留 *、& 等代码符号，缺少题目或有效选项时返回 None。"""
    if not isinstance(raw, dict):
        return None

    question = _clean_quiz_display_text(raw.get("question"))
    if not question:
        return None

    raw_options = raw.get("options")
    if not isinstance(raw_options, list):
        return None

    options: list[str] = []
    seen_lower: set[str] = set()
    for option in raw_options:
        text = _clean_quiz_display_text(option)
        text = re.sub(r"^[A-Da-d]\s*[\.\、\):：]\s*", "", text).strip()
        if not text:
            continue
        dedup_key = text.lower()
        if dedup_key in seen_lower:
            continue
        seen_lower.add(dedup_key)
        options.append(text[:160])
        if len(options) >= 4:
            break

    if len(options) < 2:
        return None

    answer = re.sub(r"[^A-D]", "", str(raw.get("correct_answer") or "").upper())
    letter = answer[:1] or "A"
    if ord(letter) - ord("A") >= len(options):
        letter = "A"

    def explanation(key: str, fallback: str) -> str:
        text = _strip_markdown(str(raw.get(key) or ""))
        return (text or fallback)[:400]

    return {
        "question": question[:300],
        "options": options,
        "correct_answer": letter,
        "explanation_correct": explanation(
            "explanation_correct", "完全正确，咱们继续。"
        ),
        "explanation_wrong": explanation(
            "explanation_wrong", "没关系，我们重新梳理一下这个知识点。"
        ),
        "explanation_guess": explanation(
            "explanation_guess", "被你说对了，不过原理还是要讲清楚。"
        ),
    }


def _parse_ppt_page(raw: object) -> int | None:
    """解析 PPT 页码，兼容正整数或「第3页」等字符串格式。"""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if 0 < raw <= 500 else None
    text = str(raw).strip()
    if not text:
        return None
    match = re.search(r"\d+", text)
    if not match:
        return None
    page = int(match.group(0))
    return page if 0 < page <= 500 else None


def _build_segment_actions(
    speech_intro: str,
    trigger: str,
    highlight_lines: list[int],
    ppt_page: int | None,
) -> list[dict[str, object]]:
    """生成连贯教学动作指令：先播报口语讲稿，再触发板书 HTML 动画与代码高亮。"""
    return [
        {
            "type": "speak",
            "text": speech_intro,
            "ppt_page": ppt_page,
        },
        {
            "type": "animate",
            "trigger": trigger,
            "highlight_lines": highlight_lines,
            "ppt_page": ppt_page,
        },
    ]


def _sanitize_board_html(raw: str) -> str:
    """移除危险标签与事件，并修复常见未闭合标签，防止 iframe 渲染白屏。"""
    cleaned = SCRIPT_TAG_PATTERN.sub("", raw or "")
    cleaned = re.sub(
        r"<(?:iframe|object|embed)\b[^>]*>[\s\S]*?</(?:iframe|object|embed)>",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"<(?:iframe|object|embed)\b[^>]*/?>",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = EVENT_HANDLER_PATTERN.sub("", cleaned)
    cleaned = JAVASCRIPT_URL_PATTERN.sub("", cleaned).strip()

    if not cleaned:
        return ""
    if "<" not in cleaned:
        cleaned = (
            '<div style="font-size:20px;line-height:1.8;">'
            f"{html.escape(cleaned)}</div>"
        )
        return cleaned[:12000]

    # 修复模型截断导致的未闭合 <style> / <svg> 标签，防止吞掉后续正文造成白屏
    open_styles = len(re.findall(r"<style\b[^>]*>", cleaned, flags=re.IGNORECASE))
    close_styles = len(re.findall(r"</style\s*>", cleaned, flags=re.IGNORECASE))
    if open_styles > close_styles:
        cleaned += "</style>" * (open_styles - close_styles)

    open_svgs = len(re.findall(r"<svg\b[^>]*>", cleaned, flags=re.IGNORECASE))
    close_svgs = len(re.findall(r"</svg\s*>", cleaned, flags=re.IGNORECASE))
    if open_svgs > close_svgs:
        cleaned += "</svg>" * (open_svgs - close_svgs)

    return cleaned[:12000]


def _normalize_trigger(raw: object, html_code: str) -> str:
    """把动画触发器收敛成安全的 CSS 类名，并尽量修正模型的不一致输出。"""
    trigger = TRIGGER_UNSAFE_PATTERN.sub("", str(raw or "")).strip("-_")[:60]
    if not trigger:
        trigger = "reveal-1"

    if trigger in html_code:
        return trigger

    # 模型偶尔写错类名：优先复用 HTML 里已经定义 .xxx.is-active 的类
    candidates = ACTIVE_CLASS_PATTERN.findall(html_code)
    if candidates:
        counts = {name: html_code.count(name) for name in set(candidates)}
        best = max(counts, key=counts.get)
        logger.warning(
            "[STORYBOARD] animation_trigger=%s 未出现在 HTML 中，"
            "改用 HTML 已有的动画类 %s",
            trigger,
            best,
        )
        return best

    logger.warning(
        "[STORYBOARD] animation_trigger=%s 未出现在 HTML 中，"
        "前端将强制展开板书",
        trigger,
    )
    return trigger


def _normalize_storyboard(
    items: list[object],
    *,
    max_segments: int = STORYBOARD_MAX_TOTAL_SEGMENTS,
) -> list[dict[str, object]]:
    """清洗分镜字段：优先解析 speech_intro + html_code 新结构，并兼容旧结构。"""
    storyboard: list[dict[str, object]] = []

    for item in items:
        if not isinstance(item, dict):
            continue

        speech_source = HTML_TAG_PATTERN.sub(
            " ", str(item.get("speech_intro") or "")
        )
        speech_intro = _strip_markdown(speech_source)
        beats = _normalize_beats(item.get("beats"))
        if beats and not speech_intro:
            speech_intro = "".join(
                str(beat.get("speech_text") or "") for beat in beats
            )

        html_code = _sanitize_board_html(str(item.get("html_code") or ""))
        if (
            not beats
            and speech_intro
            and _is_meaningful_speech(speech_intro)
            and html_code
        ):
            beats = _synthesize_beats_from_legacy(speech_intro, html_code)

        if beats and not html_code:
            html_code = _render_beats_to_html(beats, "reveal-beat")

        if (html_code or beats) and speech_intro and _is_meaningful_speech(speech_intro):
            if not beats:
                continue
            trigger = _normalize_trigger(
                item.get("animation_trigger"), html_code
            )
            highlight_lines = _parse_highlight_lines(
                item.get("highlight_lines")
            )
            ppt_page = _parse_ppt_page(item.get("ppt_page"))
            trimmed_speech = speech_intro[:800]
            storyboard.append(
                {
                    "segment_id": len(storyboard) + 1,
                    "speech_intro": trimmed_speech,
                    "html_code": html_code,
                    "animation_trigger": trigger,
                    "beats": beats,
                    "ppt_page": ppt_page,
                    "highlight_lines": highlight_lines,
                    "actions": _build_segment_actions(
                        trimmed_speech, trigger, highlight_lines, ppt_page
                    ),
                    "quiz": _normalize_quiz(item.get("quiz")),
                }
            )
            if len(storyboard) >= max_segments:
                break
            continue

        board_content = str(item.get("board_content") or "").strip()
        if not board_content or not MEANINGFUL_CHAR_PATTERN.search(
            board_content
        ):
            continue

        opening = _strip_markdown(str(item.get("speech_text") or ""))
        if opening and not _is_meaningful_speech(opening):
            opening = ""
        steps = _normalize_steps(item.get("step_by_step"))

        if steps:
            if not opening and len(steps) > 1:
                opening = steps[0]["speech_text"]
                steps = steps[1:]
        else:
            # 旧格式只有一段讲稿：把它放进第一步，避免开场白重复朗读
            if not opening:
                continue
            steps = [
                {
                    "board_highlight": "",
                    "highlight_lines": _parse_highlight_lines(
                        item.get("highlight_lines")
                    ),
                    "speech_text": opening,
                }
            ]
            opening = ""

        legacy_speech = opening or "".join(
            str(step.get("speech_text") or "") for step in steps
        )
        legacy_beats = _synthesize_beats_from_legacy(legacy_speech, board_content)
        if legacy_beats and legacy_speech:
            storyboard.append(
                {
                    "segment_id": len(storyboard) + 1,
                    "speech_intro": legacy_speech[:800],
                    "html_code": _render_beats_to_html(
                        legacy_beats, "reveal-beat"
                    ),
                    "animation_trigger": "reveal-beat",
                    "beats": legacy_beats,
                    "ppt_page": _parse_ppt_page(item.get("ppt_page")),
                    "highlight_lines": _parse_highlight_lines(
                        item.get("highlight_lines")
                    ),
                    "actions": _build_segment_actions(
                        legacy_speech[:800],
                        "reveal-beat",
                        _parse_highlight_lines(item.get("highlight_lines")),
                        _parse_ppt_page(item.get("ppt_page")),
                    ),
                    "quiz": _normalize_quiz(item.get("quiz")),
                }
            )
        else:
            storyboard.append(
                {
                    "segment_id": len(storyboard) + 1,
                    "speech_intro": "",
                    "html_code": "",
                    "animation_trigger": "",
                    "ppt_page": _parse_ppt_page(item.get("ppt_page")),
                    "speech_text": opening[:800],
                    "board_content": board_content[:2000],
                    "highlight_lines": _parse_highlight_lines(
                        item.get("highlight_lines")
                    ),
                    "step_by_step": steps,
                    "quiz": _normalize_quiz(item.get("quiz")),
                }
            )
        if len(storyboard) >= max_segments:
            break

    if not storyboard:
        raise ValueError("分镜脚本没有有效片段")
    return storyboard


def _storyboard_speech_chars(segment: dict[str, object]) -> int:
    """统计一个分镜的口播字数，兼容新 HTML 结构与旧 step 结构。"""
    if segment.get("html_code"):
        return len(str(segment.get("speech_intro") or ""))

    return len(str(segment.get("speech_text") or "")) + sum(
        len(str(step.get("speech_text") or ""))
        for step in segment.get("step_by_step") or []
    )


def _load_recent_weak_points(
    subject: str,
    exclude_task_id: int | None = None,
    limit: int = 6,
) -> list[dict[str, object]]:
    """读取历史错题，供下一次课件生成时做个性化复习引入。"""
    try:
        with SessionLocal() as db:
            task_rows = db.execute(
                select(Task.id, Task.subject, Task.wrong_questions)
                .where(Task.wrong_questions.is_not(None))
                .order_by(Task.id.desc())
                .limit(50)
            ).all()
    except Exception:  # noqa: BLE001 错题读取失败不应影响主流程
        logger.exception("读取历史薄弱点失败")
        return []

    points: list[dict[str, object]] = []
    seen: set[str] = set()

    for task_row in task_rows:
        if exclude_task_id is not None and task_row.id == exclude_task_id:
            continue

        try:
            items = json.loads(task_row.wrong_questions or "[]")
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(items, list):
            continue

        for item in reversed(items):
            if not isinstance(item, dict):
                continue
            question = str(item.get("question") or "").strip()
            if not question or question in seen:
                continue

            item_subject = str(
                item.get("subject") or task_row.subject or ""
            ).strip()
            if (
                subject
                and subject != DEFAULT_SUBJECT
                and item_subject
                and item_subject != subject
            ):
                continue

            seen.add(question)
            points.append(
                {
                    "question": question[:300],
                    "topic": str(item.get("topic") or "").strip()[:120],
                    "correct_answer": str(
                        item.get("correct_answer") or ""
                    ).strip()[:8],
                    "chosen_answer": str(
                        item.get("chosen_answer") or ""
                    ).strip()[:8],
                    "subject": item_subject or subject,
                }
            )
            if len(points) >= limit:
                return points

    return points


def _generate_single_storyboard_batch(
    *,
    subject: str,
    ppt_context: str,
    note_markdown: str,
    chunk: TranscriptChunk,
    weak_points: list[dict[str, object]] | None = None,
    image_context: str = "",
    previous_topics: list[str] | None = None,
    scene: str = "generate_storyboard",
) -> list[dict[str, object]]:
    """执行单批分镜生成：短课单次直出不凑字数，中课欠覆盖时最多补试一次。"""
    base_prompt = _build_storyboard_prompt(
        subject,
        ppt_context,
        chunk.text,
        note_markdown,
        weak_points=weak_points,
        image_context=image_context,
        chunk=chunk,
        previous_topics=previous_topics,
    )
    max_tokens = (
        STORYBOARD_SHORT_MAX_TOKENS
        if chunk.tier == "short"
        else STORYBOARD_STANDARD_MAX_TOKENS
    )
    normalize_limit = min(
        STORYBOARD_MAX_TOTAL_SEGMENTS,
        max(chunk.max_segments + 3, 12 if chunk.tier != "short" else 4),
    )
    max_attempts = 1 if chunk.is_chunked or chunk.tier == "short" else 2
    retry_note = ""
    last_storyboard: list[dict[str, object]] | None = None

    for attempt in range(1, max_attempts + 1):
        prompt = base_prompt if not retry_note else f"{base_prompt}\n\n{retry_note}\n"
        print(
            f"[STORYBOARD] 批次 {chunk.index}/{chunk.total_chunks} "
            f"第 {attempt}/{max_attempts} 次生成（tier={chunk.tier}, "
            f"建议 {chunk.min_segments}-{chunk.max_segments} 页）"
        )

        raw = llm_complete(
            prompt=prompt,
            temperature=0.55,
            max_tokens=max_tokens,
            timeout=max(STORYBOARD_TIMEOUT, settings.LLM_STORYBOARD_TIMEOUT),
            expect_json=True,
            json_root="array",
            scene=scene,
        )
        if not raw.strip():
            raise RuntimeError("大模型未返回分镜脚本")

        storyboard = _normalize_storyboard(
            _extract_json_array(raw),
            max_segments=normalize_limit,
        )
        total_chars = sum(
            _storyboard_speech_chars(segment) for segment in storyboard
        )
        print(
            f"[STORYBOARD] 批次 {chunk.index}/{chunk.total_chunks} 生成 "
            f"{len(storyboard)} 页，口播共 {total_chars} 字"
        )

        # 短课与长课单分块一律单次直出；仅中等课堂明显严重欠覆盖时重试一次
        under_covered = (
            not chunk.is_chunked
            and chunk.tier == "medium"
            and len(storyboard) < max(2, chunk.min_segments - 1)
            and total_chars < chunk.target_speech_chars[0]
        )
        if not under_covered:
            return storyboard

        last_storyboard = storyboard
        retry_note = (
            f"注意：上一次仅输出了 {len(storyboard)} 页（共 {total_chars} 字），"
            "遗漏了逐字稿中的多个真实知识点。"
            f"请忠实依据上方录音逐字稿，补全遗漏的核心定义、公式与例题，"
            f"按真实知识点边界输出 {chunk.min_segments} 到 {chunk.max_segments} 个分镜，"
            "严禁编造录音未讲过的内容，也禁止生成纯标题页。"
        )

    if last_storyboard is not None:
        logger.warning("中等课堂分镜重排后仍略精简，返回最后一次有效生成结果")
        return last_storyboard

    raise RuntimeError("分镜脚本生成失败")


def _generate_storyboard(
    subject: str,
    ppt_context: str,
    transcribed_text: str,
    note_markdown: str,
    weak_points: list[dict[str, object]] | None = None,
    image_context: str = "",
    *,
    on_progress: Callable[[int, str], None] | None = None,
    check_cancelled: Callable[[], None] | None = None,
) -> list[dict[str, object]]:
    """按录音真实信息量动态生成分镜：短/中课单次直出，超长课无损分批 Map-Reduce 合并。"""
    chunks = plan_transcript_chunks(
        transcribed_text,
        ppt_text=ppt_context,
        image_notes=image_context,
    )
    print(
        f"[STORYBOARD] 开始动态分镜编排：subject={subject}, "
        f"transcript_chars={len(transcribed_text.strip())}, "
        f"chunks={len(chunks)}, tier={chunks[0].tier}"
    )

    if len(chunks) == 1:
        single = _generate_single_storyboard_batch(
            subject=subject,
            ppt_context=ppt_context,
            note_markdown=note_markdown,
            chunk=chunks[0],
            weak_points=weak_points,
            image_context=image_context,
            scene="generate_storyboard",
        )
        return merge_chunk_storyboards(
            [single],
            max_total_segments=STORYBOARD_MAX_TOTAL_SEGMENTS,
        )

    # 超长课堂：顺序分批生成（512 MB 内存与速率友好）+ 滚动主题衔接 + 单块异常隔离
    succeeded_batches: list[list[dict[str, object]]] = []
    previous_topics: list[str] = []
    failed_indices: list[int] = []

    for chunk in chunks:
        if check_cancelled is not None:
            check_cancelled()
        if on_progress is not None:
            pct = 80 + int(((chunk.index - 1) / chunk.total_chunks) * 15)
            on_progress(
                pct,
                f"正在分批编排板书分镜（第 {chunk.index}/{chunk.total_chunks} 批）…",
            )
        try:
            batch_segments = _generate_single_storyboard_batch(
                subject=subject,
                ppt_context=ppt_context,
                note_markdown=note_markdown,
                chunk=chunk,
                weak_points=weak_points if chunk.index == 1 else None,
                image_context=image_context,
                previous_topics=previous_topics or None,
                scene=f"generate_storyboard_chunk_{chunk.index}",
            )
            if batch_segments:
                succeeded_batches.append(batch_segments)
                previous_topics = summarize_segment_topics(batch_segments)
        except TaskCancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 单批异常不拖垮整节长课
            failed_indices.append(chunk.index)
            logger.warning(
                "[STORYBOARD] 超长课第 %d/%d 分块生成失败，已降级跳过并保留其余分块：%s",
                chunk.index,
                chunk.total_chunks,
                exc,
            )

    if not succeeded_batches:
        raise RuntimeError(
            f"超长课全部 {len(chunks)} 个分块分镜均生成失败"
        )

    merged = merge_chunk_storyboards(
        succeeded_batches,
        max_total_segments=STORYBOARD_MAX_TOTAL_SEGMENTS,
    )
    if not merged:
        raise RuntimeError("分块分镜合并结果为空")

    print(
        f"[STORYBOARD] 超长课分批合并完成：{len(succeeded_batches)}/{len(chunks)} 批成功"
        f"（跳过失败批次={failed_indices}），最终输出 {len(merged)} 页板书"
    )
    return merged


def _extract_json_object(raw: str) -> dict[str, object]:
    """从模型输出中提取 JSON 对象，兼容代码围栏与前后解释文字。"""
    text = raw.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("模型输出中未找到 JSON 对象")

    data = json.loads(text[start : end + 1])
    if not isinstance(data, dict):
        raise ValueError("模型输出不是 JSON 对象")
    return data


def _build_remedial_prompt(
    subject: str,
    question: str,
    focus: str,
    lecture_context: str,
    note_context: str,
    retry_note: str = "",
    source: str = "companion",
) -> str:
    retry_part = f"\n{retry_note}\n" if retry_note else ""
    if source == "quiz":
        scene = "学生刚选错了随堂小测，请先一句安慰，再用最直白的大白话拆解错因和正确答案。"
    else:
        scene = "伴读把学生卡壳的问题递给你了，请用最直白的大白话和生活比喻讲透这一个点。"

    return (
        f"{TEACHER_AUTHOR}\n\n"
        f"你正在 1v1 直播讲授 {subject}。{scene}\n"
        "【极速极简重讲 + 关键字触发板书要求】\n"
        "1. 速度优先！总口播控制在 80 到 120 个汉字以内，拆成 3 到 4 个短句节拍。\n"
        '2. 每条的 board_html 必须极简（大字、高亮 <mark>、<code>，可选给元素加 data-fx="draw|flow|focus|underline|count"），绝不写 <style> 或长句；\n'
        "3. 每条必须带 2 到 3 个在 speech_text 中真实出现的 trigger_keywords（且不同条之间关键词尽量不重复），"
        "确保老师说到哪句的词就触发哪块板书！\n"
        f"{retry_part}"
        "只输出一个 JSON 对象，不要解释、不要代码围栏，格式如下：\n"
        '{"beats": [{"speech_text": "这个指针的本质其实就是一块内存地址。", '
        '"board_html": "<div class=\'board-item\'>指针 = <mark>内存地址</mark></div>", '
        '"trigger_keywords": ["指针", "内存地址", "本质"], '
        '"kind": "concept"}]}\n\n'
        f"## 聚焦薄弱点\n{focus.strip()[:160] or '当前卡壳知识点'}\n\n"
        f"## 学生问题 / 错题\n{question.strip()[:600]}\n\n"
        f"## 刚才讲的内容\n{lecture_context.strip()[:500] or '（无）'}\n\n"
        f"## 笔记参考\n{note_context.strip()[:600] or '（无）'}\n"
    )


def generate_remedial_segment(
    question: str,
    focus: str,
    subject: str,
    lecture_context: str = "",
    note_context: str = "",
    source: str = "companion",
) -> dict[str, object]:
    """主讲李老师极速补救重讲：输出关键字触发 beats 并自动拼装板书，压进 10 秒内返回。"""
    retry_note = ""
    for _ in range(2):
        prompt = _build_remedial_prompt(
            subject=subject,
            question=question,
            focus=focus,
            lecture_context=lecture_context,
            note_context=note_context,
            retry_note=retry_note,
            source=source,
        )
        raw = llm_complete(
            prompt=prompt,
            temperature=0.65,
            max_tokens=768,
            timeout=settings.FAST_LLM_TIMEOUT,
            expect_json=True,
            json_root="object",
            scene="generate_remedial",
            fast=True,
        )
        if not raw.strip():
            retry_note = "上一次没有返回内容，请严格按 JSON 对象重新输出。"
            continue

        try:
            data = _extract_json_object(raw)
        except (ValueError, json.JSONDecodeError):
            retry_note = (
                '请只输出 JSON：{"beats":[{"speech_text":"...","board_html":"<div class=\'board-item\'>...</div>","trigger_keywords":["..."],"kind":"concept"}]}'
            )
            continue

        beats = _normalize_beats(data.get("beats"))
        if beats:
            speech_intro = "".join(
                str(beat.get("speech_text") or "") for beat in beats
            )
            trigger = "reveal-remedial"
            html_code = _render_beats_to_html(beats, trigger)
            print(
                f"[REMEDIAL] 极速生成关键字板书：重点={focus[:40]}，"
                f"{len(beats)} 节拍，口播 {len(speech_intro)} 字"
            )
            return {
                "speech_intro": speech_intro[:400],
                "html_code": html_code,
                "animation_trigger": trigger,
                "beats": beats,
            }

        # 兼容模型仍按旧结构返回 speech_intro + html_code
        speech_source = HTML_TAG_PATTERN.sub(
            " ", str(data.get("speech_intro") or "")
        )
        speech_intro = _strip_markdown(speech_source)
        html_code = _sanitize_board_html(str(data.get("html_code") or ""))
        if html_code and speech_intro and _is_meaningful_speech(speech_intro):
            trigger = _normalize_trigger(
                data.get("animation_trigger"), html_code
            )
            return {
                "speech_intro": speech_intro[:400],
                "html_code": html_code,
                "animation_trigger": trigger,
                "beats": [],
            }

        retry_note = "缺少有效 beats，请重新按 JSON 输出 3 到 4 条极简节拍。"

    raise RuntimeError("主讲老师暂时没能生成补救板书，请稍后再试")


def process_audio_task(task_id: int) -> None:
    """后台任务：依次处理多个音频，合并文本后交给大模型生成知识框架与分镜。"""
    print(f"[TASK {task_id}] 开始处理")

    try:
        with SessionLocal() as db:
            task = db.get(Task, task_id)
            if task is None:
                print(f"[TASK {task_id}] 任务不存在，跳过")
                logger.warning("任务 %s 不存在，跳过处理", task_id)
                return
            if task.status == "cancelled" or is_task_cancelled(task_id):
                print(f"[TASK {task_id}] 任务已取消，跳过处理")
                return

            if task.filepaths:
                try:
                    raw_paths = json.loads(task.filepaths)
                    if not isinstance(raw_paths, list):
                        raise ValueError("filepaths 不是数组")
                    filepaths = [
                        item for item in raw_paths if isinstance(item, str)
                    ]
                except (json.JSONDecodeError, ValueError) as exc:
                    logger.warning(
                        "任务 %s 的 filepaths 解析失败，回退到 filepath：%s",
                        task_id,
                        exc,
                    )
                    filepaths = [task.filepath]
            else:
                filepaths = [task.filepath]

            audio_paths = [
                settings.BASE_DIR / filepath for filepath in filepaths
            ]
            task_subject = task.subject or DEFAULT_SUBJECT
            task_filename = task.filename or ""
            task_course_name = (task.course_name or "").strip() or None
            task_ppt_context = task.ppt_context or ""
            task_image_context = task.image_context or ""
    except Exception:  # noqa: BLE001 读取任务失败时仅记录日志
        logger.exception("读取任务 %s 失败", task_id)
        print(f"[TASK {task_id}] 读取任务失败")
        return

    try:
        dashscope_api_key = os.getenv("DASHSCOPE_API_KEY")
        if not dashscope_api_key:
            raise RuntimeError(
                "未配置 DASHSCOPE_API_KEY，请在 backend/.env 中设置后重试"
            )

        if not audio_paths:
            raise RuntimeError("任务没有可处理的音频文件")

        print(
            f"[TASK {task_id}] 任务包含 {len(audio_paths)} 个音频文件，"
            f"课程={task_subject}，PPT 文本 {len(task_ppt_context)} 字符，"
            f"图片上下文 {len(task_image_context)} 字符"
        )

        _update_task_progress(
            task_id,
            5,
            f"开始处理 {len(audio_paths)} 个音频文件…",
        )

        try:
            _check_task_cancelled(task_id)
            transcribed_text = _transcribe_files(
                audio_paths, dashscope_api_key, task_id
            )
        except (TaskCancelledError, RuntimeError):
            raise
        except Exception as exc:
            raise RuntimeError(f"音频预处理或识别失败：{exc}") from exc

        _check_task_cancelled(task_id)

        # 用户不再手填课程名，这里根据 PPT 或转写内容自动识别
        if task_subject.strip() in ("", DEFAULT_SUBJECT):
            _update_task_progress(
                task_id, 55, "音频识别完成，AI 正在识别课程科目…"
            )
            task_subject = _infer_subject(
                transcribed_text,
                task_ppt_context,
                task_image_context,
            )
            print(f"[TASK {task_id}] 使用自动识别课程：{task_subject}")
        else:
            _update_task_progress(
                task_id, 55, "音频识别完成，准备生成笔记…"
            )

        _check_task_cancelled(task_id)

        _update_task_progress(
            task_id,
            62,
            "AI 正在深度备课，生成启发式讲稿与笔记…",
        )

        try:
            result = _call_llm(
                transcribed_text,
                task_subject,
                task_ppt_context,
                task_image_context,
                on_progress=lambda pct, msg: _update_task_progress(task_id, pct, msg),
                check_cancelled=lambda: _check_task_cancelled(task_id),
            )
        except (TaskCancelledError, RuntimeError):
            raise
        except Exception as exc:
            raise RuntimeError(f"知识框架生成失败：{exc}") from exc

        _check_task_cancelled(task_id)

        if not task_course_name:
            try:
                task_course_name = extract_course_name_from_notes(
                    notes=result,
                    subject=task_subject,
                    ppt_context=task_ppt_context,
                    filename=task_filename,
                )
                print(f"[TASK {task_id}] AI 提炼课程名：{task_course_name}")
            except Exception as exc:  # noqa: BLE001
                logger.warning("[TASK %s] 课程名提炼异常：%s", task_id, exc)
                task_course_name = extract_fallback_course_name(
                    subject=task_subject,
                    notes=result,
                    filename=task_filename,
                )

        _update_task_progress(
            task_id,
            80,
            "笔记已生成，正在编排分步讲解脚本与板书…",
        )

        # 分镜脚本属于增强能力：生成失败不影响笔记落库，用笔记分段兜底
        try:
            weak_points = _load_recent_weak_points(
                task_subject,
                exclude_task_id=task_id,
            )
            if weak_points:
                print(
                    f"[STORYBOARD] 注入 {len(weak_points)} 条历史薄弱点，"
                    "用于第一段复习引入"
                )
            storyboard = _generate_storyboard(
                task_subject,
                task_ppt_context,
                transcribed_text,
                result,
                weak_points=weak_points,
                image_context=task_image_context,
                on_progress=lambda pct, msg: _update_task_progress(task_id, pct, msg),
                check_cancelled=lambda: _check_task_cancelled(task_id),
            )
            print(
                f"[STORYBOARD] 分镜脚本生成完成：{len(storyboard)} 个片段"
            )
        except TaskCancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 兜底保证直播可播放
            logger.exception("任务 %s 分镜脚本生成失败，使用兜底分镜", task_id)
            print(f"[STORYBOARD] 分镜生成失败，改用兜底方案：{exc}")
            storyboard = _fallback_storyboard(result)

        _check_task_cancelled(task_id)
        _update_task_progress(task_id, 96, "正在保存结果…")

        storyboard_json = json.dumps(storyboard, ensure_ascii=False)
        status = "completed"
        status_message = "处理完成"
    except TaskCancelledError:
        print(f"[TASK {task_id}] 已响应用户取消指令，停止后续 ASR/LLM 处理")
        logger.info("任务 %s 已按用户要求取消并中止", task_id)
        status = "cancelled"
        result = None
        storyboard_json = None
        status_message = "任务已由用户取消"
    except ASRFatalError as exc:
        message = str(exc)
        _report_fatal_asr(f"任务 {task_id} 已停止：{message}")
        status = "failed"
        result = (
            "ASR 服务调用失败："
            f"{message}\n\n"
            "请检查阿里云百炼的免费额度、账户余额与 "
            "DASHSCOPE_API_KEY 后重新上传音频。"
        )
        storyboard_json = None
        status_message = (
            "ASR 额度或鉴权异常，任务已停止；请检查百炼账户后重试"
        )[:255]
    except Exception as exc:  # noqa: BLE001 失败时需记录任意错误
        logger.exception("任务 %s 处理失败", task_id)
        print(f"[TASK {task_id}] 处理失败：{exc}")
        status = "failed"
        result = f"处理失败：{exc}"
        storyboard_json = None
        status_message = f"处理失败：{exc}"[:255]

    try:
        with SessionLocal() as db:
            task = db.get(Task, task_id)
            if task is None:
                logger.warning("任务 %s 已不存在，结果未写入", task_id)
                return

            # 若数据库在收尾前已被标记为 cancelled，绝不覆写为 completed/failed
            if task.status == "cancelled" and status != "cancelled":
                logger.info("任务 %s 已被取消，保留 cancelled 状态", task_id)
                return

            task.status = status
            if status != "cancelled":
                task.result = result
                task.storyboard = storyboard_json
            task.subject = task_subject
            if task_course_name and not (task.course_name or "").strip():
                task.course_name = task_course_name
            task.status_message = status_message
            if status == "completed":
                task.progress = 100
            db.commit()
    except Exception:  # noqa: BLE001 数据库写入失败时记录日志
        logger.exception("任务 %s 结果写入失败", task_id)
        print(f"[TASK {task_id}] 结果写入失败")
        return
    finally:
        clear_task_cancelled(task_id)

    print(f"[TASK {task_id}] 处理结束，状态={status}")


def reorganize_course_with_materials(
    *,
    task_id: int,
    subject: str,
    transcribed_text: str,
    existing_result: str,
    ppt_context: str,
    image_context: str,
) -> tuple[str, list[dict[str, object]]]:
    """在不重新转写录音的前提下，结合已有逐字稿与全部累计课件/板书重新生成讲义与动态分页板书。

    若笔记或分镜任一阶段生成失败则直接抛出异常，由调用方原子回滚并保留原课程数据。
    """
    source_transcript = (transcribed_text or "").strip() or (existing_result or "").strip()
    if not source_transcript and not (ppt_context or "").strip() and not (image_context or "").strip():
        raise RuntimeError("课程缺少可用的逐字稿或补充资料，无法融合更新板书")

    normalized_subject = (subject or "").strip() or DEFAULT_SUBJECT
    effective_transcript = source_transcript or "（本课程无录音逐字稿，请依据课件与板书资料编排讲义与板书）"

    new_result = _call_llm(
        effective_transcript,
        normalized_subject,
        ppt_context or "",
        image_context or "",
    )
    if not (new_result or "").strip():
        raise RuntimeError("融合更新讲义返回为空")

    weak_points = _load_recent_weak_points(
        normalized_subject,
        exclude_task_id=task_id,
    )
    new_storyboard = _generate_storyboard(
        normalized_subject,
        ppt_context or "",
        effective_transcript,
        new_result,
        weak_points=weak_points,
        image_context=image_context or "",
    )
    if not new_storyboard:
        raise RuntimeError("融合更新板书分镜返回为空")

    return new_result, new_storyboard

