"""异步后台思维导图生成与 Markdown 大纲规范化服务。"""

from __future__ import annotations

import logging
import re
import threading

from app.config import settings
from app.database import SessionLocal
from app.models.task import Task
from app.services.audio_processing import is_task_cancelled
from app.services.llm_service import llm_complete

logger = logging.getLogger(__name__)

_MINDMAP_LOCK = threading.Lock()
_MINDMAP_GENERATING: set[int] = set()
_MINDMAP_ERRORS: dict[int, str] = {}

MAX_NOTES_CHARS = 14000
MAX_MINDMAP_DEPTH = 3  # 0..3 共 4 级（0/2/4/6 空格缩进）

_FENCE_EDGE_RE = re.compile(r"^```(?:markdown|md|markmap|text)?\s*$", re.IGNORECASE)
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_LIST_ITEM_RE = re.compile(r"^([ \t]*)(?:[-*+•]|(?:\d+[.)]))\s+(.+?)\s*$")


def is_mindmap_generating(task_id: int) -> bool:
    """检查任务是否正在后台生成思维导图。"""
    with _MINDMAP_LOCK:
        return task_id in _MINDMAP_GENERATING


def get_mindmap_error(task_id: int) -> str | None:
    """获取任务最近一次思维导图生成失败原因。"""
    with _MINDMAP_LOCK:
        return _MINDMAP_ERRORS.get(task_id)


def clear_mindmap_state(task_id: int) -> None:
    """清空任务在内存中的思维导图生成状态与错误缓存。"""
    with _MINDMAP_LOCK:
        _MINDMAP_GENERATING.discard(task_id)
        _MINDMAP_ERRORS.pop(task_id, None)


def acquire_mindmap_slot(task_id: int) -> bool:
    """原子占用导图后台生成槽位，防止同一任务重复并发生成。"""
    with _MINDMAP_LOCK:
        if task_id in _MINDMAP_GENERATING:
            return False
        _MINDMAP_GENERATING.add(task_id)
        _MINDMAP_ERRORS.pop(task_id, None)
        return True


def release_mindmap_slot(task_id: int) -> None:
    """释放导图后台生成槽位。"""
    with _MINDMAP_LOCK:
        _MINDMAP_GENERATING.discard(task_id)


def _strip_code_fences(raw: str) -> list[str]:
    """移除外层 ```markdown 围栏，提取核心文本行。"""
    lines = [line.rstrip() for line in raw.replace("\r\n", "\n").split("\n")]
    start = 0
    while start < len(lines) and not lines[start].strip():
        start += 1
    end = len(lines)
    while end > start and not lines[end - 1].strip():
        end -= 1

    trimmed = lines[start:end]
    if trimmed and _FENCE_EDGE_RE.match(trimmed[0].strip()):
        trimmed = trimmed[1:]
        if trimmed and trimmed[-1].strip() == "```":
            trimmed = trimmed[:-1]
    return [line for line in trimmed if not _FENCE_EDGE_RE.match(line.strip()) and line.strip() != "```"]


def _clean_node_label(text: str) -> str:
    """清理节点冗余空格并收敛单行展示，保留代码关键字与符号。"""
    cleaned = re.sub(r"\s+", " ", text).strip()
    # 移除纯装饰性末尾冒号，避免代码片段误删
    if cleaned.endswith("：") and len(cleaned) > 2:
        cleaned = cleaned[:-1].strip()
    return cleaned


def normalize_mindmap_markdown(
    raw: str,
    fallback_title: str = "课堂知识导图",
) -> str:
    """将大模型或笔记 Markdown 规范化为 4 级以内的 2 空格缩进列表。"""
    if not raw or not raw.strip():
        raise ValueError("生成的思维导图大纲为空")

    lines = _strip_code_fences(raw)
    parsed: list[tuple[int, str]] = []
    heading_base_depth = -1
    indent_stack: list[int] = []

    for raw_line in lines:
        stripped = raw_line.strip()
        if not stripped:
            continue

        heading_match = _HEADING_RE.match(stripped)
        if heading_match:
            level = len(heading_match.group(1))
            label = _clean_node_label(heading_match.group(2))
            if not label:
                continue
            depth = min(MAX_MINDMAP_DEPTH, max(0, level - 1))
            heading_base_depth = depth
            indent_stack.clear()
            parsed.append((depth, label))
            continue

        list_match = _LIST_ITEM_RE.match(raw_line)
        if list_match:
            raw_indent = list_match.group(1).replace("\t", "  ")
            indent_len = len(raw_indent)
            label = _clean_node_label(list_match.group(2))
            if not label:
                continue

            while indent_stack and indent_stack[-1] > indent_len:
                indent_stack.pop()
            if not indent_stack or indent_len > indent_stack[-1]:
                indent_stack.append(indent_len)

            list_offset = len(indent_stack) - 1
            base = heading_base_depth + 1 if heading_base_depth >= 0 else 0
            depth = min(MAX_MINDMAP_DEPTH, base + list_offset)
            parsed.append((depth, label))

    if len(parsed) < 2:
        raise ValueError("生成的思维导图大纲为空")

    min_depth = min(depth for depth, _ in parsed)
    if min_depth > 0:
        parsed = [(max(0, depth - min_depth), label) for depth, label in parsed]

    root_count = sum(1 for depth, _ in parsed if depth == 0)
    safe_title = _clean_node_label(fallback_title) or "课堂知识导图"
    if root_count != 1:
        parsed = [(0, safe_title)] + [
            (min(MAX_MINDMAP_DEPTH, depth + 1), label) for depth, label in parsed
        ]

    normalized_lines = [
        f"{'  ' * min(MAX_MINDMAP_DEPTH, max(0, depth))}- {label}"
        for depth, label in parsed
    ]
    return "\n".join(normalized_lines)


def build_static_mindmap_from_notes(
    notes: str,
    fallback_title: str = "课堂知识导图",
) -> str:
    """确定性从 Markdown 笔记抽取思维导图（用于演示数据，零大模型调用）。"""
    safe_title = _clean_node_label(fallback_title) or "课堂知识导图"
    try:
        return normalize_mindmap_markdown(notes, fallback_title=safe_title)
    except ValueError:
        return f"- {safe_title}\n  - 暂无导图节点"


def _build_mindmap_prompt(subject: str, notes: str) -> str:
    """构造异步全局思维导图生成 Prompt。"""
    clipped_notes = notes.strip()
    if len(clipped_notes) > MAX_NOTES_CHARS:
        clipped_notes = clipped_notes[:MAX_NOTES_CHARS] + "\n…（后续内容已截断）"

    subject_label = subject.strip() or "通用课程"
    return (
        "请将以下课堂笔记总结为层级分明的思维导图，使用 Markdown 列表格式"
        "（如 `- 核心概念 \\n  - 子概念`），最高支持 4 级层级。\n\n"
        "严格输出规范：\n"
        f"1. 第 1 级仅保留 1 个根节点，概括整堂课主题（如 `- {subject_label}：核心知识体系`）。\n"
        "2. 第 2 级提炼 3～6 个核心知识模块，第 3 级列出关键概念、公式或代码要点，第 4 级补充易错点或简短例子。\n"
        "3. 严格使用 2 个空格逐级缩进（`- ` 开头），最多 4 级（即最多 6 个前导空格），严禁超过 4 级。\n"
        "4. 每个节点精炼控制在 6～28 字，准确保留代码符号（如 `*p`、`&a`、`->`）和关键公式。\n"
        "5. 直接输出纯 Markdown 列表正文，不要输出 ``` 代码块围栏、标题 # 或任何前后解释文字。\n\n"
        f"课程名称：{subject_label}\n"
        "课堂笔记如下：\n"
        f"{clipped_notes}"
    )


def _derive_fallback_title(subject: str, filename: str) -> str:
    """构造根节点兜底标题。"""
    clean_subject = (subject or "").strip()
    clean_file = (filename or "").strip()
    if clean_subject and clean_subject != "通用课程":
        return f"{clean_subject} 知识导图"
    if clean_file:
        stem = clean_file.rsplit(".", 1)[0].strip()
        if stem:
            return stem[:40]
    return "课堂知识导图"


def generate_mindmap_task(
    task_id: int,
    *,
    force: bool = False,
    _already_acquired: bool = False,
) -> None:
    """后台异步任务：基于课堂核心笔记生成全局 Markdown 思维导图并落库。"""
    if not _already_acquired:
        if not acquire_mindmap_slot(task_id):
            logger.info("[MINDMAP] 任务 %s 已在后台生成中，跳过重复调度", task_id)
            return

    try:
        with SessionLocal() as db:
            task = db.get(Task, task_id)
            if task is None:
                logger.info("[MINDMAP] 任务 %s 不存在，跳过生成", task_id)
                return
            if task.status != "completed" or is_task_cancelled(task_id):
                logger.info(
                    "[MINDMAP] 任务 %s 状态=%s，不满足生成条件，跳过",
                    task_id,
                    task.status,
                )
                return
            notes = (task.result or "").strip()
            if not notes:
                logger.info("[MINDMAP] 任务 %s 笔记为空，跳过生成", task_id)
                return
            if not force and (task.mindmap_data or "").strip():
                logger.info("[MINDMAP] 任务 %s 已有思维导图数据，跳过生成", task_id)
                return

            task_subject = task.subject or "通用课程"
            task_filename = task.filename or ""

        fallback_title = _derive_fallback_title(task_subject, task_filename)
        prompt = _build_mindmap_prompt(task_subject, notes)
        system_prompt = (
            "你是一名擅长结构化提炼课程知识体系的教研专家。"
            "只输出干净、层级清晰的 2 空格缩进 Markdown 列表。"
        )

        logger.info(
            "[MINDMAP] 任务 %s 开始后台生成全局思维导图（notes_chars=%s）",
            task_id,
            len(notes),
        )
        raw_output = llm_complete(
            prompt=prompt,
            system_prompt=system_prompt,
            temperature=0.3,
            max_tokens=2048,
            timeout=settings.LLM_TIMEOUT,
            scene="generate_mindmap",
        )
        mindmap_md = normalize_mindmap_markdown(
            raw_output,
            fallback_title=fallback_title,
        )

        if is_task_cancelled(task_id):
            logger.info("[MINDMAP] 任务 %s 生成期间已取消，放弃写回", task_id)
            return

        with SessionLocal() as db:
            task = db.get(Task, task_id)
            if task is None or task.status != "completed":
                logger.info("[MINDMAP] 任务 %s 写回前状态已变更，跳过落库", task_id)
                return
            task.mindmap_data = mindmap_md
            db.commit()

        with _MINDMAP_LOCK:
            _MINDMAP_ERRORS.pop(task_id, None)

        logger.info(
            "[MINDMAP] 任务 %s 思维导图后台生成完成（chars=%s）",
            task_id,
            len(mindmap_md),
        )
    except Exception as exc:  # noqa: BLE001 后台任务兜底，不向线程池抛出未捕获异常
        logger.exception("[MINDMAP] 任务 %s 思维导图后台生成失败", task_id)
        with _MINDMAP_LOCK:
            _MINDMAP_ERRORS[task_id] = str(exc)[:200] or "生成失败"
    finally:
        release_mindmap_slot(task_id)
