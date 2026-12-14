"""收藏夹文件夹 CRUD 与 AI 智能分类推荐接口。"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, load_only

from app.config import settings
from app.database import get_db
from app.models.folder import Folder
from app.models.task import Task
from app.services.folder_service import (
    _norm_key,
    recommend_folder_for_content,
    serialize_folder,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["folders"])

MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"


class FolderCreateRequest(BaseModel):
    name: str
    icon: str = "folder"
    description: str = ""


class FolderUpdateRequest(BaseModel):
    name: str | None = None
    icon: str | None = None
    description: str | None = None


class FolderRecommendRequest(BaseModel):
    task_id: int | None = None
    favorite_type: str = "board"
    title: str = ""
    subject: str = ""
    content_summary: str = ""


def _parse_favorites_raw(raw: str | None) -> list[dict[str, object]]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def _clean_folder_input(raw_name: str) -> str:
    cleaned = re.sub(r"\s+", " ", (raw_name or "")).strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")
    if len(cleaned) > 32:
        raise HTTPException(status_code=400, detail="文件夹名称最多 32 个字符")
    return cleaned


@router.get("/folders")
def list_folders(db: Session = Depends(get_db)) -> dict[str, object]:
    """列出全部文件夹及每个文件夹内的整门课/板书收藏计数。"""
    folders = db.scalars(
        select(Folder).order_by(Folder.sort_order.asc(), Folder.id.asc())
    ).all()
    folder_ids = {folder.id for folder in folders}

    counts: dict[int, dict[str, int]] = {
        fid: {"total": 0, "course": 0, "board": 0} for fid in folder_ids
    }
    uncategorized_count = 0
    total_favorites = 0

    raw_favorites_list = db.scalars(
        select(Task.favorites).where(Task.favorites.is_not(None))
    ).all()
    for raw_favorites in raw_favorites_list:
        for item in _parse_favorites_raw(raw_favorites):
            total_favorites += 1
            raw_fid = item.get("folder_id")
            fid = raw_fid if isinstance(raw_fid, int) and raw_fid in folder_ids else None
            ftype = (
                "course"
                if str(item.get("favorite_type") or "board") == "course"
                else "board"
            )
            if fid is None:
                uncategorized_count += 1
            else:
                counts[fid]["total"] += 1
                counts[fid][ftype] += 1

    serialized = [
        serialize_folder(
            folder,
            item_count=counts[folder.id]["total"],
            course_count=counts[folder.id]["course"],
            board_count=counts[folder.id]["board"],
        )
        for folder in folders
    ]
    return {
        "folders": serialized,
        "uncategorized_count": uncategorized_count,
        "total_favorites": total_favorites,
    }


@router.post("/folders")
def create_folder(
    payload: FolderCreateRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """新建收藏文件夹。"""
    clean_name = _clean_folder_input(payload.name)
    existing_folders = db.scalars(select(Folder)).all()
    if any(_norm_key(f.name) == _norm_key(clean_name) for f in existing_folders):
        raise HTTPException(status_code=409, detail=f"文件夹「{clean_name}」已存在")

    now = datetime.now(timezone.utc)
    max_order = max((f.sort_order for f in existing_folders), default=-1)
    folder = Folder(
        name=clean_name,
        icon=(payload.icon or "folder").strip()[:32] or "folder",
        description=(payload.description or "").strip()[:255],
        sort_order=max_order + 1,
        created_at=now,
        updated_at=now,
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    return serialize_folder(folder)


@router.patch("/folders/{folder_id}")
def update_folder(
    folder_id: int,
    payload: FolderUpdateRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """重命名或更新文件夹元信息。"""
    folder = db.get(Folder, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    if payload.name is not None:
        clean_name = _clean_folder_input(payload.name)
        others = db.scalars(
            select(Folder).where(Folder.id != folder_id)
        ).all()
        if any(_norm_key(other.name) == _norm_key(clean_name) for other in others):
            raise HTTPException(status_code=409, detail=f"文件夹「{clean_name}」已存在")
        folder.name = clean_name

    if payload.icon is not None:
        folder.icon = payload.icon.strip()[:32] or "folder"
    if payload.description is not None:
        folder.description = payload.description.strip()[:255]

    folder.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(folder)
    return serialize_folder(folder)


@router.delete("/folders/{folder_id}")
def delete_folder(
    folder_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """删除文件夹并将原归属内容安全释放到“未分类”，绝不误删收藏内容。"""
    folder = db.get(Folder, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    released_items = 0
    tasks_with_folder = db.scalars(
        select(Task)
        .options(load_only(Task.id, Task.folder_id))
        .where(Task.folder_id == folder_id)
    ).all()
    for task in tasks_with_folder:
        task.folder_id = None

    tasks_with_favs = db.scalars(
        select(Task)
        .options(load_only(Task.id, Task.favorites))
        .where(Task.favorites.is_not(None))
    ).all()
    for task in tasks_with_favs:
        favorites = _parse_favorites_raw(task.favorites)
        changed = False
        for item in favorites:
            if item.get("folder_id") == folder_id:
                item["folder_id"] = None
                item["folder_name"] = "未分类"
                changed = True
                released_items += 1
        if changed:
            task.favorites = json.dumps(favorites, ensure_ascii=False)

    db.delete(folder)
    db.commit()
    return {
        "deleted": True,
        "folder_id": folder_id,
        "released_items": released_items,
    }


@router.post("/favorites/recommend_folder")
def recommend_favorite_folder(
    payload: FolderRecommendRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """AI 智能归类：结合用户现有文件夹列表与当前收藏内容，推荐放入或建议新建文件夹。"""
    title = (payload.title or "").strip()
    subject = (payload.subject or "").strip()
    summary = (payload.content_summary or "").strip()
    fav_type = "course" if payload.favorite_type == "course" else "board"

    if payload.task_id == 0 and MOCK_DATA_PATH.is_file():
        try:
            mock_data = json.loads(MOCK_DATA_PATH.read_text(encoding="utf-8"))
            if isinstance(mock_data, dict):
                subject = subject or str(mock_data.get("subject") or "C语言")
                title = title or str(
                    mock_data.get("course_name") or f"{subject}-指针与内存管理"
                )
                summary = summary or str(mock_data.get("result") or "")[:800]
        except (OSError, json.JSONDecodeError):
            pass
    elif payload.task_id is not None and payload.task_id > 0:
        task_row = db.execute(
            select(Task.subject, Task.course_name, Task.result).where(
                Task.id == payload.task_id
            )
        ).first()
        if task_row is not None:
            subject = subject or (task_row.subject or "").strip()
            title = title or (task_row.course_name or "").strip()
            summary = summary or (task_row.result or "").strip()[:800]

    return recommend_folder_for_content(
        db,
        content_title=title,
        content_summary=summary,
        subject=subject,
        favorite_type=fav_type,
    )
