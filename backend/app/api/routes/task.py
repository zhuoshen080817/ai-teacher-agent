"""任务查询接口。"""

import json
import logging
import threading
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models.folder import Folder
from app.models.task import Task
from app.services.audio_processing import (
    clear_task_cancelled,
    mark_task_cancelled,
    process_audio_task,
)
from app.services.mindmap_service import (
    acquire_mindmap_slot,
    build_static_mindmap_from_notes,
    clear_mindmap_state,
    generate_mindmap_task,
    get_mindmap_error,
    is_mindmap_generating,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["task"])

MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"

_MOCK_TASK_CACHE_LOCK = threading.Lock()
_MOCK_TASK_CACHE_KEY: tuple[str, int, int] | None = None
_MOCK_TASK_CACHE_BASE: dict[str, object] | None = None


def _format_utc_iso(dt: datetime | None) -> str:
    """将数据库时间标准化为带时区的 UTC ISO 字符串，兼容旧版无时区行。"""
    if dt is None:
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    normalized = (
        dt.replace(tzinfo=timezone.utc)
        if dt.tzinfo is None
        else dt.astimezone(timezone.utc)
    )
    return normalized.isoformat(timespec="seconds")


def _parse_storyboard(raw: str | None) -> list[dict[str, object]]:
    """把数据库里的分镜 JSON 解析为数组；旧任务返回空数组。"""
    if not raw:
        return []

    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []

    return data if isinstance(data, list) else []


def _has_course_favorite(raw_favorites: str | None) -> bool:
    """判断任务是否已整门课收藏。"""
    if not raw_favorites:
        return False
    try:
        items = json.loads(raw_favorites)
    except (json.JSONDecodeError, TypeError):
        return False
    if not isinstance(items, list):
        return False
    return any(
        isinstance(item, dict) and item.get("favorite_type") == "course"
        for item in items
    )


def _resolve_mindmap_status_from_flags(
    task_id: int,
    status: str,
    has_result: bool,
    has_mindmap: bool,
) -> str:
    """基于轻量标记推断任务当前的思维导图生成状态。"""
    if has_mindmap:
        return "ready"
    if status in ("pending", "processing"):
        return "pending"
    if status != "completed" or not has_result:
        return "unavailable"
    if is_mindmap_generating(task_id):
        return "generating"
    if get_mindmap_error(task_id):
        return "failed"
    return "idle"


def _resolve_mindmap_status(task: Task) -> str:
    """推断任务当前的思维导图生成状态。"""
    return _resolve_mindmap_status_from_flags(
        task.id,
        task.status,
        bool((task.result or "").strip()),
        bool((task.mindmap_data or "").strip()),
    )


def _load_cached_mock_task_base() -> dict[str, object]:
    """基于 (path, mtime_ns, size) 缓存 mock_data.json 解析与静态思维导图结果。"""
    global _MOCK_TASK_CACHE_KEY, _MOCK_TASK_CACHE_BASE

    try:
        stat = MOCK_DATA_PATH.stat()
    except OSError as exc:
        raise HTTPException(
            status_code=404,
            detail=f"未找到测试数据文件：{MOCK_DATA_PATH}",
        ) from exc

    if not MOCK_DATA_PATH.is_file():
        raise HTTPException(
            status_code=404,
            detail=f"未找到测试数据文件：{MOCK_DATA_PATH}",
        )

    cache_key = (str(MOCK_DATA_PATH), stat.st_mtime_ns, stat.st_size)
    with _MOCK_TASK_CACHE_LOCK:
        if _MOCK_TASK_CACHE_KEY == cache_key and _MOCK_TASK_CACHE_BASE is not None:
            return _MOCK_TASK_CACHE_BASE

    try:
        data = json.loads(MOCK_DATA_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.exception("读取 mock_data.json 失败")
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 读取失败，请检查 JSON 格式",
        ) from exc

    if not isinstance(data, dict):
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 顶层必须是对象",
        )

    storyboard = data.get("storyboard")
    if not isinstance(storyboard, list):
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 缺少 storyboard 数组",
        )

    notes_text = str(data.get("result", "") or "")
    subject_text = str(data.get("subject", "通用课程") or "通用课程")
    base_payload: dict[str, object] = {
        "task_id": data.get("task_id", 0),
        "filename": data.get("filename", "测试数据"),
        "subject": subject_text,
        "course_name": str(
            data.get("course_name") or f"{subject_text}-指针与内存管理"
        ),
        "folder_id": None,
        "folder_name": None,
        "is_course_favorited": False,
        "status": "completed",
        "result": notes_text,
        "storyboard": storyboard,
        "mindmap_data": build_static_mindmap_from_notes(
            notes_text,
            fallback_title=f"{subject_text} 知识导图",
        ),
        "mindmap_status": "ready",
    }

    with _MOCK_TASK_CACHE_LOCK:
        _MOCK_TASK_CACHE_KEY = cache_key
        _MOCK_TASK_CACHE_BASE = base_payload
    return base_payload


@router.get("/mock_task")
def get_mock_task() -> dict[str, object]:
    """免上传测试数据：直接返回项目根目录的 mock_data.json。"""
    base_payload = _load_cached_mock_task_base()
    return {
        **base_payload,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


@router.get("/tasks")
def list_tasks(
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """按创建时间倒序返回最近的任务，用于前端历史记录（列投影避免读取大文本列）。"""
    has_result_expr = (
        func.length(func.trim(func.coalesce(Task.result, ""))) > 0
    ).label("has_result")
    has_mindmap_expr = (
        func.length(func.trim(func.coalesce(Task.mindmap_data, ""))) > 0
    ).label("has_mindmap")

    rows = db.execute(
        select(
            Task.id,
            Task.filename,
            Task.subject,
            Task.course_name,
            Task.folder_id,
            Task.status,
            Task.favorites,
            Task.created_at,
            Folder.id.label("valid_folder_id"),
            Folder.name.label("folder_name"),
            has_result_expr,
            has_mindmap_expr,
        )
        .outerjoin(Folder, Task.folder_id == Folder.id)
        .where(Task.id > 0)
        .order_by(Task.id.desc())
        .limit(limit)
    ).all()

    items: list[dict[str, object]] = []
    for row in rows:
        has_result = bool(row.has_result)
        has_mindmap = bool(row.has_mindmap)
        valid_folder_id = row.valid_folder_id
        items.append(
            {
                "task_id": row.id,
                "filename": row.filename,
                "subject": row.subject,
                "course_name": (row.course_name or "").strip() or None,
                "folder_id": valid_folder_id,
                "folder_name": (
                    row.folder_name if valid_folder_id is not None else None
                ),
                "is_course_favorited": _has_course_favorite(row.favorites),
                "status": row.status,
                "has_result": has_result,
                "has_mindmap": has_mindmap,
                "mindmap_status": _resolve_mindmap_status_from_flags(
                    row.id,
                    row.status,
                    has_result,
                    has_mindmap,
                ),
                "created_at": _format_utc_iso(row.created_at),
            }
        )
    return items


def _parse_asr_summary(raw: str | None) -> dict[str, object] | None:
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    return {
        "completed": bool(data.get("completed")),
        "total_chunks": int(data.get("total_chunks") or 0),
        "done_chunks": int(data.get("done_chunks") or 0),
        "failed_chunks": int(data.get("failed_chunks") or 0),
    }


@router.get("/task/{task_id}")
def get_task(task_id: int, db: Session = Depends(get_db)) -> dict[str, object]:
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    folder_obj = (
        db.get(Folder, task.folder_id) if task.folder_id is not None else None
    )

    return {
        "task_id": task.id,
        "filename": task.filename,
        "filepath": task.filepath,
        "status": task.status,
        "subject": task.subject,
        "course_name": (task.course_name or "").strip() or None,
        "folder_id": folder_obj.id if folder_obj is not None else None,
        "folder_name": folder_obj.name if folder_obj is not None else None,
        "is_course_favorited": _has_course_favorite(task.favorites),
        "progress": task.progress,
        "status_message": task.status_message,
        "has_transcript": bool((task.transcribed_text or "").strip()),
        "asr_summary": _parse_asr_summary(task.asr_chunks),
        "result": task.result,
        "storyboard": _parse_storyboard(task.storyboard),
        "mindmap_data": task.mindmap_data,
        "mindmap_status": _resolve_mindmap_status(task),
        "created_at": _format_utc_iso(task.created_at),
    }


@router.post("/task/{task_id}/retry")
def retry_task(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """基于已落库的 ASR 分片断点重试失败或中断的任务，避免重复转写。"""
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.status == "completed":
        return {
            "task_id": task.id,
            "status": task.status,
            "restarted": False,
            "message": "任务已完成，无需重试",
        }

    clear_task_cancelled(task.id)
    clear_mindmap_state(task.id)
    task.status = "pending"
    task.mindmap_data = None
    task.status_message = "正在从已存档断点继续处理…"
    db.commit()

    background_tasks.add_task(process_audio_task, task.id)
    background_tasks.add_task(generate_mindmap_task, task.id)
    return {
        "task_id": task.id,
        "status": task.status,
        "restarted": True,
        "asr_summary": _parse_asr_summary(task.asr_chunks),
    }


@router.post("/task/{task_id}/cancel")
def cancel_task(
    task_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """取消正在等待或处理中的任务，立即停止后续 ASR/LLM 调用以节省 Token。"""
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    if task.status == "completed":
        return {
            "task_id": task.id,
            "status": task.status,
            "cancelled": False,
            "message": "任务已完成，无需取消",
        }

    if task.status == "cancelled":
        mark_task_cancelled(task.id)
        clear_mindmap_state(task.id)
        return {
            "task_id": task.id,
            "status": "cancelled",
            "cancelled": True,
            "message": "任务已取消",
        }

    task.status = "cancelled"
    task.status_message = "任务已由用户取消"
    db.commit()
    mark_task_cancelled(task.id)
    clear_mindmap_state(task.id)
    logger.info("任务 %s 已被用户取消", task.id)
    return {
        "task_id": task.id,
        "status": "cancelled",
        "cancelled": True,
        "message": "已取消当前整理任务",
    }


@router.get("/task/{task_id}/mindmap")
def get_task_mindmap(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """查询任务全局思维导图；若历史任务尚未生成则在后台异步补生成。"""
    if task_id == 0:
        mock_payload = get_mock_task()
        return {
            "task_id": 0,
            "status": "ready",
            "mindmap_data": mock_payload["mindmap_data"],
            "subject": mock_payload["subject"],
            "filename": mock_payload["filename"],
            "message": "思维导图已就绪",
        }

    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    mindmap_data = (task.mindmap_data or "").strip()
    if mindmap_data:
        return {
            "task_id": task.id,
            "status": "ready",
            "mindmap_data": mindmap_data,
            "subject": task.subject,
            "filename": task.filename,
            "message": "思维导图已就绪",
        }

    if task.status in ("pending", "processing"):
        return {
            "task_id": task.id,
            "status": "pending",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "课堂笔记仍在整理中，完成后将自动在后台生成思维导图",
        }

    if task.status != "completed" or not (task.result or "").strip():
        return {
            "task_id": task.id,
            "status": "unavailable",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "该任务暂无可用笔记，无法生成思维导图",
        }

    if is_mindmap_generating(task.id):
        return {
            "task_id": task.id,
            "status": "generating",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "导图正在后台生成中，请稍后刷新",
        }

    last_error = get_mindmap_error(task.id)
    if last_error:
        return {
            "task_id": task.id,
            "status": "failed",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": f"导图生成失败：{last_error}",
        }

    # 历史已完成任务尚未生成过导图：不阻塞当前响应，触发一次后台补生成
    if acquire_mindmap_slot(task.id):
        background_tasks.add_task(
            generate_mindmap_task,
            task.id,
            _already_acquired=True,
        )

    return {
        "task_id": task.id,
        "status": "generating",
        "mindmap_data": None,
        "subject": task.subject,
        "filename": task.filename,
        "message": "导图正在后台生成中，请稍后刷新",
    }


@router.post("/task/{task_id}/mindmap/regenerate")
def regenerate_task_mindmap(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """手动触发在后台重新生成全局思维导图。"""
    if task_id == 0:
        mock_payload = get_mock_task()
        return {
            "task_id": 0,
            "status": "ready",
            "mindmap_data": mock_payload["mindmap_data"],
            "subject": mock_payload["subject"],
            "filename": mock_payload["filename"],
            "message": "思维导图已就绪",
        }

    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.status != "completed" or not (task.result or "").strip():
        raise HTTPException(
            status_code=400,
            detail="该任务尚未生成完整笔记，暂不支持重新生成思维导图",
        )

    if acquire_mindmap_slot(task.id):
        background_tasks.add_task(
            generate_mindmap_task,
            task.id,
            force=True,
            _already_acquired=True,
        )

    return {
        "task_id": task.id,
        "status": "generating",
        "mindmap_data": None,
        "subject": task.subject,
        "filename": task.filename,
        "message": "导图正在后台生成中，请稍后刷新",
    }
