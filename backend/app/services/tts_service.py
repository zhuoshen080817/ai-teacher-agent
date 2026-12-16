"""DashScope CosyVoice 语音合成服务。"""

import asyncio
import hashlib
import logging
import os
import re
import socket
import ssl
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

from dotenv import load_dotenv

from app.config import settings

load_dotenv(settings.BASE_DIR / ".env")

logger = logging.getLogger(__name__)

# 固定使用 v3-flash + longanhuan_v3（龙安欢），不再回退到 v2。
# 实测 cosyvoice-v2 / longxiaochun_v2 在当前文本上会触发 418，因此彻底移除回退。
DEFAULT_MODEL = "cosyvoice-v3-flash"
DEFAULT_VOICE = "longanhuan_v3"

# 音色显示名，供前端展示；未收录的音色直接显示 voice id
VOICE_DISPLAY_NAMES = {
    "longanhuan_v3": "龙安欢",
    "longanhuan_v2": "龙安欢",
    "longxiaochun_v2": "龙小淳",
    "longxiaoxia_v2": "龙小夏",
    "longxiaocheng_v2": "龙小诚",
    "longyuan_v2": "龙媛",
}

TTS_MAX_CHARS = 1000
TTS_MIN_MEANINGFUL_CHARS = 2
TTS_CACHE_LIMIT = 40
# 512 MB 免费容器内存红线：严格限制语音 LRU 缓存总字节 <= 16 MB、单条 <= 4 MB
TTS_CACHE_MAX_BYTES = 16 * 1024 * 1024
TTS_CACHE_MAX_ITEM_BYTES = 4 * 1024 * 1024
TTS_SPEED_MIN = 0.5
TTS_SPEED_MAX = 2.0
TTS_WS_CONNECT_TIMEOUT = 10
TTS_WS_CALL_TIMEOUT_MS = 18000
TTS_REQUEST_TIMEOUT_SECONDS = 25.0
TTS_INFLIGHT_WAIT_TIMEOUT_SECONDS = 25.0
TTS_MAX_RETRIES = 2
TTS_EXECUTOR_MAX_WORKERS = 4
TTS_WARMUP_COOLDOWN_SECONDS = 120.0
DASHSCOPE_WS_HOST = "dashscope.aliyuncs.com"


def _load_dashscope_tts():
    """惰性加载 DashScope TTS SDK，避免应用冷启动时引入重型依赖。"""
    import dashscope
    from dashscope.audio.tts_v2 import AudioFormat, SpeechSynthesizer

    return dashscope, AudioFormat, SpeechSynthesizer


def _get_tts_format():
    """按需获取 16kHz 单声道 WAV 音频格式枚举。"""
    _, audio_format, _ = _load_dashscope_tts()
    return audio_format.WAV_16000HZ_MONO_16BIT

@dataclass
class _InflightCall:
    event: threading.Event = field(default_factory=threading.Event)
    audio: bytes | None = None
    error: BaseException | None = None


_cache: OrderedDict[str, bytes] = OrderedDict()
_cache_bytes = 0
_cache_lock = threading.Lock()
_inflight: dict[str, _InflightCall] = {}
_inflight_lock = threading.Lock()
_tts_executor: ThreadPoolExecutor | None = None
_tts_executor_lock = threading.Lock()
_warmup_lock = threading.Lock()
_last_warmup_ts = 0.0


def _get_tts_executor() -> ThreadPoolExecutor:
    """获取独立有界 TTS 工作线程池，避免慢合成耗尽 FastAPI 默认线程池拖垮 /api/health 等接口。"""
    global _tts_executor
    with _tts_executor_lock:
        if _tts_executor is None:
            _tts_executor = ThreadPoolExecutor(
                max_workers=TTS_EXECUTOR_MAX_WORKERS,
                thread_name_prefix="tts-worker",
            )
        return _tts_executor


def shutdown_tts_pool() -> None:
    """应用关闭时释放独立 TTS 工作线程池。"""
    global _tts_executor
    with _tts_executor_lock:
        executor = _tts_executor
        _tts_executor = None
    if executor is not None:
        executor.shutdown(wait=False, cancel_futures=True)


def _ensure_dashscope_no_proxy() -> None:
    """将阿里云域名追加到 NO_PROXY/no_proxy，避免国内语音 WebSocket 误绕海外代理产生冷启动超时。"""
    targets = (DASHSCOPE_WS_HOST, ".aliyuncs.com")
    for env_key in ("NO_PROXY", "no_proxy"):
        raw = os.environ.get(env_key, "")
        existing = [item.strip() for item in raw.split(",") if item.strip()]
        lower_set = {item.lower() for item in existing}
        changed = False
        for host in targets:
            if host.lower() not in lower_set:
                existing.append(host)
                lower_set.add(host.lower())
                changed = True
        if changed:
            os.environ[env_key] = ",".join(existing)


_ensure_dashscope_no_proxy()


def warmup_tts_connection_async(force: bool = False) -> None:
    """零计费后台预热：仅完成 DNS、系统 TLS 根证书加载与 443 TCP/TLS 握手，不发起任何 API 调用。"""
    global _last_warmup_ts
    now = time.monotonic()
    with _warmup_lock:
        if not force and _last_warmup_ts > 0 and (now - _last_warmup_ts) < TTS_WARMUP_COOLDOWN_SECONDS:
            return
        _last_warmup_ts = now

    def _run_warmup() -> None:
        _ensure_dashscope_no_proxy()
        try:
            ctx = ssl.create_default_context()
            with socket.create_connection((DASHSCOPE_WS_HOST, 443), timeout=8) as raw_sock:
                with ctx.wrap_socket(raw_sock, server_hostname=DASHSCOPE_WS_HOST):
                    pass
            logger.info("[TTS] 零计费 TLS 预热完成：%s:443", DASHSCOPE_WS_HOST)
        except Exception as exc:  # noqa: BLE001 预热失败仅记录日志，不影响主流程
            logger.debug("[TTS] TLS 预热跳过或失败：%s", exc)

    threading.Thread(target=_run_warmup, name="tts-tls-warmup", daemon=True).start()

CODE_FENCE_PATTERN = re.compile(r"```[\s\S]*?```")
BLOCK_MATH_PATTERN = re.compile(r"\$\$[\s\S]*?\$\$")
INLINE_MATH_PATTERN = re.compile(r"\$[^$\n]{1,300}\$")
LATEX_COMMAND_PATTERN = re.compile(r"\\[A-Za-z]+")
LATEX_RESIDUE_PATTERN = re.compile(r"[\\{}$^_~]")
MARKDOWN_MARK_PATTERN = re.compile(r"[*_`#>~]")
MEANINGFUL_CHAR_PATTERN = re.compile(r"[0-9A-Za-z\u4e00-\u9fff]")
SYMBOL_ONLY_LINE_PATTERN = re.compile(
    r"^[\s\-—–_=+*#.,，。;；:：!！?？、|/\\()（）\[\]【】<>《》\"'“”‘’…·`~]+$"
)


def clean_text_for_tts(text: str) -> str:
    """清洗朗读文本：剔除 LaTeX、Markdown 与纯符号行，避免 CosyVoice 418。"""
    if not text:
        return ""

    cleaned = CODE_FENCE_PATTERN.sub("，请看屏幕上的代码。", text)
    cleaned = BLOCK_MATH_PATTERN.sub("，请看屏幕上的公式。", cleaned)
    cleaned = INLINE_MATH_PATTERN.sub("这个表达式", cleaned)

    cleaned = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", cleaned)
    cleaned = re.sub(
        r"^\s{0,3}#{1,6}\s*", "", cleaned, flags=re.MULTILINE
    )
    cleaned = re.sub(r"^\s*[-*+]\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*\d+\.\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*>\s?", "", cleaned, flags=re.MULTILINE)

    # 表格竖线改为停顿，避免朗读成一串「竖线」（只处理行内空白，保留换行）
    cleaned = re.sub(r"[ \t]*\|[ \t]*", "，", cleaned)

    # 残留的 LaTeX 命令与符号，例如 \int、\alpha、\frac{}{}
    cleaned = LATEX_COMMAND_PATTERN.sub("", cleaned)
    cleaned = LATEX_RESIDUE_PATTERN.sub("", cleaned)
    cleaned = MARKDOWN_MARK_PATTERN.sub("", cleaned)

    # 丢弃纯符号行、空行，以及清洗后没有任何文字/数字的行
    lines: list[str] = []
    for line in cleaned.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if SYMBOL_ONLY_LINE_PATTERN.fullmatch(stripped):
            continue
        if not MEANINGFUL_CHAR_PATTERN.search(stripped):
            continue
        lines.append(stripped)

    cleaned = "\n".join(lines)
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r"\n{2,}", "\n", cleaned)
    return cleaned.strip()


def is_tts_text_usable(text: str) -> bool:
    """清洗后是否仍值得调用 TTS：纯符号或极短文本直接跳过，避免 418。"""
    normalized = " ".join(clean_text_for_tts(text).split())
    if not normalized:
        return False
    return (
        len(MEANINGFUL_CHAR_PATTERN.findall(normalized))
        >= TTS_MIN_MEANINGFUL_CHARS
    )


def _patch_wav_header(audio: bytes) -> bytes:
    """CosyVoice 流式 WAV 的长度字段是占位值，修正后浏览器才能正确识别时长。"""
    if len(audio) <= 44 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        return audio
    if audio[36:40] != b"data":
        return audio

    fixed = bytearray(audio)
    fixed[4:8] = (len(audio) - 8).to_bytes(4, "little")
    fixed[40:44] = (len(audio) - 44).to_bytes(4, "little")
    return bytes(fixed)


def _voice_display_name(voice: str) -> str:
    return VOICE_DISPLAY_NAMES.get(voice, voice)


def resolve_tts_config(voice_override: str | None = None) -> tuple[str, str]:
    """固定返回 v3-flash + longanhuan_v3，彻底避免回退到 v2 触发 418。"""
    if voice_override and voice_override.strip() not in {"", DEFAULT_VOICE}:
        logger.warning(
            "[TTS] 忽略请求音色 %s，强制使用 %s",
            voice_override,
            DEFAULT_VOICE,
        )
    return DEFAULT_MODEL, DEFAULT_VOICE


def get_tts_info() -> dict[str, str]:
    """前端展示用的当前音色信息。"""
    model, voice = resolve_tts_config()
    return {
        "model": model,
        "voice": voice,
        "display_name": _voice_display_name(voice),
    }


def _get_cache(key: str) -> bytes | None:
    with _cache_lock:
        value = _cache.get(key)
        if value is not None:
            _cache.move_to_end(key)
        return value


def _set_cache(key: str, audio: bytes) -> None:
    global _cache_bytes
    item_size = len(audio)
    if item_size == 0 or item_size > TTS_CACHE_MAX_ITEM_BYTES or item_size > TTS_CACHE_MAX_BYTES:
        return
    with _cache_lock:
        old = _cache.pop(key, None)
        if old is not None:
            _cache_bytes -= len(old)
        _cache[key] = audio
        _cache_bytes += item_size
        _cache.move_to_end(key)
        while len(_cache) > TTS_CACHE_LIMIT or _cache_bytes > TTS_CACHE_MAX_BYTES:
            _, evicted = _cache.popitem(last=False)
            _cache_bytes -= len(evicted)


def clear_tts_cache() -> None:
    """清空内存 TTS 缓存（用于测试隔离或运维回收）。"""
    global _cache_bytes
    with _cache_lock:
        _cache.clear()
        _cache_bytes = 0


def get_tts_cache_stats() -> dict[str, int]:
    """返回当前 TTS 内存缓存条目数与字节占用。"""
    with _cache_lock:
        return {
            "entries": len(_cache),
            "bytes": _cache_bytes,
            "max_entries": TTS_CACHE_LIMIT,
            "max_bytes": TTS_CACHE_MAX_BYTES,
        }


def _call_cosyvoice(
    model: str,
    voice: str,
    text: str,
    api_key: str,
    speed: float = 1.0,
) -> bytes:
    _ensure_dashscope_no_proxy()
    dashscope_mod, _, synthesizer_cls = _load_dashscope_tts()
    dashscope_mod.api_key = api_key
    synthesizer = synthesizer_cls(
        model=model,
        voice=voice,
        format=_get_tts_format(),
        speech_rate=speed,
    )
    try:
        # 突破 SDK 默认 5s WebSocket 握手硬限制，冷启动给予 15s 宽限期
        connect_fn = getattr(synthesizer, "_SpeechSynthesizer__connect", None)
        if callable(connect_fn):
            connect_fn(timeout_seconds=TTS_WS_CONNECT_TIMEOUT)
        return synthesizer.call(text, timeout_millis=TTS_WS_CALL_TIMEOUT_MS)
    except Exception:
        try:
            synthesizer.close()
        except Exception:  # noqa: BLE001 清理连接异常无需外抛
            pass
        raise


def _is_timeout_tts_error(exc: Exception) -> bool:
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError, socket.timeout)):
        return True
    message = str(exc).lower()
    return "timed out" in message or "timeout" in message


def _is_transient_tts_error(exc: Exception) -> bool:
    message = str(exc).lower()
    if "418" in message or "invalidparameter" in message:
        return False
    if isinstance(exc, (TimeoutError, ConnectionError, OSError)):
        return True
    keywords = ("websocket", "timed out", "timeout", "connection", "closed", "eof")
    return any(word in message for word in keywords)


def _friendly_error(model: str, voice: str, error: Exception) -> str:
    """把上游底层异常映射为简洁中文，绝不向客户端泄漏裸英文堆栈或 SDK 报错。"""
    del model, voice
    if _is_timeout_tts_error(error):
        return "语音合成超时，已切换为静默图文伴读，可稍后点击重试"
    message = str(error)
    if "418" in message or "InvalidParameter" in message:
        return "本段内容暂无法语音合成，已切换为静默图文伴读"
    return "语音合成服务暂时不可用，已切换为静默图文伴读，请稍后再试"


def _synthesize_with_retry(
    model: str,
    selected_voice: str,
    normalized: str,
    api_key: str,
    speech_rate: float,
) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(1, TTS_MAX_RETRIES + 1):
        try:
            audio = _call_cosyvoice(
                model, selected_voice, normalized, api_key, speech_rate
            )
            if audio:
                return _patch_wav_header(audio)
            last_exc = RuntimeError(
                f"CosyVoice 未返回音频数据（model={model}, voice={selected_voice}）"
            )
        except Exception as exc:  # noqa: BLE001 瞬态连接异常自动重试
            last_exc = exc
            if attempt < TTS_MAX_RETRIES and _is_transient_tts_error(exc):
                backoff = 0.35 * attempt
                logger.warning(
                    "[TTS] 第 %d/%d 次合成遇瞬态连接异常，%.2fs 后重试：%s",
                    attempt,
                    TTS_MAX_RETRIES,
                    backoff,
                    exc,
                )
                time.sleep(backoff)
                continue
            break

        if attempt < TTS_MAX_RETRIES:
            backoff = 0.35 * attempt
            logger.warning(
                "[TTS] 第 %d/%d 次合成返回空音频，%.2fs 后重试",
                attempt,
                TTS_MAX_RETRIES,
                backoff,
            )
            time.sleep(backoff)

    assert last_exc is not None
    logger.warning(
        "[TTS] CosyVoice 合成失败：model=%s, voice=%s, chars=%s, error=%s",
        model,
        selected_voice,
        len(normalized),
        last_exc,
    )
    print(
        f"[TTS] 合成失败：model={model}, voice={selected_voice}, "
        f"error={last_exc}"
    )
    friendly = _friendly_error(model, selected_voice, last_exc)
    if _is_timeout_tts_error(last_exc):
        raise TimeoutError(friendly) from last_exc
    raise RuntimeError(friendly) from last_exc


def synthesize_speech(
    text: str,
    voice: str | None = None,
    speed: float = 1.0,
) -> bytes:
    """把文本合成为 16kHz 单声道 WAV，支持原生语速、单飞去重与瞬态重试。"""
    api_key = os.getenv("DASHSCOPE_API_KEY")
    if not api_key:
        raise RuntimeError(
            "未配置 DASHSCOPE_API_KEY，请在 backend/.env 中设置后重试"
        )

    try:
        speech_rate = float(speed)
    except (TypeError, ValueError):
        speech_rate = 1.0
    speech_rate = min(TTS_SPEED_MAX, max(TTS_SPEED_MIN, speech_rate))

    normalized = " ".join(clean_text_for_tts(text).split())
    if not normalized:
        raise ValueError("文本清洗后没有可朗读内容")
    if len(normalized) > TTS_MAX_CHARS:
        raise ValueError(f"单段合成文本不能超过 {TTS_MAX_CHARS} 个字符")

    model, selected_voice = resolve_tts_config(voice)

    cache_key = hashlib.sha256(
        f"{model}|{selected_voice}|{speech_rate:.2f}|{normalized}".encode("utf-8")
    ).hexdigest()
    cached = _get_cache(cache_key)
    if cached is not None:
        print(f"[TTS] 命中缓存：{len(normalized)} 个字符")
        return cached

    # 单飞锁：相同文本并发请求只执行一次合成，其余请求共享成功结果或失败异常，杜绝失败雪崩
    owner = False
    with _inflight_lock:
        entry = _inflight.get(cache_key)
        if entry is None:
            entry = _InflightCall()
            _inflight[cache_key] = entry
            owner = True

    if not owner:
        completed = entry.event.wait(timeout=TTS_INFLIGHT_WAIT_TIMEOUT_SECONDS)
        if not completed:
            raise TimeoutError("语音合成超时，已切换为静默图文伴读，可稍后点击重试")
        if entry.audio is not None:
            return entry.audio
        if entry.error is not None:
            raise entry.error
        cached = _get_cache(cache_key)
        if cached is not None:
            return cached
        raise RuntimeError("语音合成服务暂时不可用，已切换为静默图文伴读，请稍后再试")

    try:
        cached = _get_cache(cache_key)
        if cached is not None:
            entry.audio = cached
            return cached

        print(
            f"[TTS] 开始合成：model={model}, voice={selected_voice}, "
            f"speed={speech_rate:.2f}, chars={len(normalized)}（原始 {len(text)}）"
        )
        audio = _synthesize_with_retry(
            model, selected_voice, normalized, api_key, speech_rate
        )
        _set_cache(cache_key, audio)
        entry.audio = audio
        print(
            f"[TTS] 合成完成：model={model}, voice={selected_voice}, "
            f"{len(audio)} 字节"
        )
        return audio
    except BaseException as exc:
        entry.error = exc
        raise
    finally:
        with _inflight_lock:
            if _inflight.get(cache_key) is entry:
                _inflight.pop(cache_key, None)
        entry.event.set()


# 架构红线：单 worker 容器下严禁在主事件循环或共享默认线程池同步等待 TTS 上游
async def synthesize_speech_async(
    text: str,
    voice: str | None = None,
    speed: float = 1.0,
) -> bytes:
    """在独立有界线程池执行 TTS 合成并施加上限超时，保证 /api/health 与其他路由 0 阻塞。"""
    loop = asyncio.get_running_loop()
    executor = _get_tts_executor()
    future = loop.run_in_executor(executor, synthesize_speech, text, voice, speed)
    try:
        return await asyncio.wait_for(future, timeout=TTS_REQUEST_TIMEOUT_SECONDS)
    except asyncio.TimeoutError as exc:
        logger.warning(
            "[TTS] 合成超过硬上限 %.1fs，主动返回 504 降级",
            TTS_REQUEST_TIMEOUT_SECONDS,
        )
        raise TimeoutError(
            "语音合成超时，已切换为静默图文伴读，可稍后点击重试"
        ) from exc
