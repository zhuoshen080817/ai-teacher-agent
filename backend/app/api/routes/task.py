"""任务查询接口。"""

import json
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models.task import Task
from app.services.audio_processing import (
    clear_task_cancelled,
    mark_task_cancelled,
    process_audio_task,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["task"])

MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"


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


@router.get("/mock_task")
def get_mock_task() -> dict[str, object]:
    """免上传测试数据：直接返回项目根目录的 mock_data.json。"""
    if not MOCK_DATA_PATH.is_file():
        raise HTTPException(
            status_code=404,
            detail=f"未找到测试数据文件：{MOCK_DATA_PATH}",
        )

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

    return {
        "task_id": data.get("task_id", 0),
        "filename": data.get("filename", "测试数据"),
        "subject": data.get("subject", "通用课程"),
        "status": "completed",
        "result": data.get("result", ""),
        "storyboard": storyboard,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


@router.get("/tasks")
def list_tasks(
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """按创建时间倒序返回最近的任务，用于前端历史记录。"""
    tasks = db.scalars(
        select(Task)
        .where(Task.id > 0)
        .order_by(Task.id.desc())
        .limit(limit)
    ).all()

    return [
        {
            "task_id": task.id,
            "filename": task.filename,
            "status": task.status,
            "created_at": _format_utc_iso(task.created_at),
        }
        for task in tasks
    ]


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

    return {
        "task_id": task.id,
        "filename": task.filename,
        "filepath": task.filepath,
        "status": task.status,
        "subject": task.subject,
        "progress": task.progress,
        "status_message": task.status_message,
        "has_transcript": bool((task.transcribed_text or "").strip()),
        "asr_summary": _parse_asr_summary(task.asr_chunks),
        "result": task.result,
        "storyboard": _parse_storyboard(task.storyboard),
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
    task.status = "pending"
    task.status_message = "正在从已存档断点继续处理…"
    db.commit()

    background_tasks.add_task(process_audio_task, task.id)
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
    logger.info("任务 %s 已被用户取消", task.id)
    return {
        "task_id": task.id,
        "status": "cancelled",
        "cancelled": True,
        "message": "已取消当前整理任务",
    }
