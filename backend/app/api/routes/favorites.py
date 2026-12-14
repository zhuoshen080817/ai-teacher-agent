"""板书收藏与错题记录接口。"""

import json
import logging
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, load_only

from app.config import settings
from app.database import get_db
from app.models.folder import Folder
from app.models.task import Task
from app.services.audio_processing import (
    _normalize_trigger,
    _sanitize_board_html,
)
from app.services.folder_service import (
    extract_fallback_course_name,
    get_or_create_folder_by_name,
)
from app.services.weak_point_service import tag_mistake_records_task
from app.services.weight_engine import record_question_attempt

logger = logging.getLogger(__name__)

router = APIRouter(tags=["favorites"])

MOCK_TASK_FILENAME = "演示课程 · 板书收藏"
MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"


class FavoriteCreateRequest(BaseModel):
    segment_id: int = 0
    title: str = ""
    custom_name: str = ""
    subject: str = "通用课程"
    speech_intro: str = ""
    html_code: str = ""
    animation_trigger: str = "reveal-1"
    board_content: str = ""
    source: str = "segment"
    favorite_type: str = "board"
    folder_id: int | None = None
    new_folder_name: str = ""


class FavoriteUpdateRequest(BaseModel):
    custom_name: str | None = None
    title: str | None = None
    folder_id: int | None = None
    new_folder_name: str | None = None
    clear_folder: bool = False


class WrongQuestionRequest(BaseModel):
    segment_id: int = 0
    question: str
    options: list[str] = []
    correct_answer: str = ""
    chosen_answer: str = ""
    topic: str = ""
    subject: str = "通用课程"
    difficulty: str = ""
    is_hard: bool | None = None
    is_error_prone: bool | None = None
    knowledge_points: list[str] = Field(default_factory=list)


def _parse_list(raw: str | None) -> list[dict[str, object]]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def _ensure_task(
    db: Session,
    task_id: int,
    subject: str,
    filename: str,
) -> Task:
    """真实任务直接返回；task_id=0 时创建演示收藏专用任务。"""
    task = db.get(Task, task_id)
    if task is not None:
        return task

    if task_id != 0:
        raise HTTPException(status_code=404, detail="任务不存在")

    task = Task(
        id=0,
        filename=MOCK_TASK_FILENAME,
        filepath="",
        subject=subject or "通用课程",
        status="completed",
        progress=100,
        result="",
        favorites="[]",
        wrong_questions="[]",
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return task


def _clean_subject(value: str) -> str:
    return value.strip() or "通用课程"


def _resolve_target_folder(
    db: Session,
    *,
    folder_id: int | None,
    new_folder_name: str | None,
    clear_folder: bool = False,
) -> tuple[int | None, str]:
    """解析目标归属文件夹，返回 (folder_id, folder_name)。"""
    if clear_folder:
        return None, "未分类"
    clean_new = (new_folder_name or "").strip()
    if clean_new:
        try:
            folder = get_or_create_folder_by_name(db, clean_new)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return folder.id, folder.name
    if folder_id is not None:
        folder = db.get(Folder, folder_id)
        if folder is None:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")
        return folder.id, folder.name
    return None, "未分类"


def _enrich_favorite_item(
    favorite: dict[str, object],
    *,
    task: Task | None = None,
    task_id: int | None = None,
    filename: str | None = None,
    task_subject: str | None = None,
    course_name: str | None = None,
    folder_names: dict[int, str],
) -> dict[str, object]:
    resolved_task_id = task.id if task is not None else task_id
    resolved_filename = task.filename if task is not None else (filename or "")
    resolved_task_subject = (
        task.subject if task is not None else (task_subject or "通用课程")
    )
    resolved_course_name = (
        (task.course_name or "").strip()
        if task is not None
        else (course_name or "").strip()
    )

    raw_fid = favorite.get("folder_id")
    valid_fid = raw_fid if isinstance(raw_fid, int) and raw_fid in folder_names else None
    fav_type = (
        "course"
        if str(favorite.get("favorite_type") or "board") == "course"
        else "board"
    )
    raw_title = str(favorite.get("title") or "").strip()
    custom_name = str(favorite.get("custom_name") or raw_title or "").strip()
    display_title = custom_name or raw_title or (
        resolved_course_name if fav_type == "course" else "课堂板书"
    )
    return {
        **favorite,
        "title": display_title,
        "custom_name": custom_name or display_title,
        "favorite_type": fav_type,
        "folder_id": valid_fid,
        "folder_name": folder_names.get(valid_fid, "未分类") if valid_fid is not None else "未分类",
        "course_name": str(
            favorite.get("course_name") or resolved_course_name
        ),
        "task_id": resolved_task_id,
        "filename": resolved_filename,
        "task_subject": resolved_task_subject,
    }


@router.post("/tasks/{task_id}/favorites")
def create_favorite(
    task_id: int,
    payload: FavoriteCreateRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """收藏单页板书或整门课程，支持自定义重命名与智能归类到指定文件夹。"""
    subject = _clean_subject(payload.subject)
    fav_type = "course" if payload.favorite_type == "course" else "board"
    task = _ensure_task(db, task_id, subject, MOCK_TASK_FILENAME)
    favorites = _parse_list(task.favorites)
    saved_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    resolved_folder_id, resolved_folder_name = _resolve_target_folder(
        db,
        folder_id=payload.folder_id,
        new_folder_name=payload.new_folder_name,
    )

    if fav_type == "course":
        notes_text = (task.result or "").strip()
        segment_count = 0
        if task.storyboard:
            try:
                sb = json.loads(task.storyboard)
                if isinstance(sb, list):
                    segment_count = len(sb)
            except (json.JSONDecodeError, TypeError):
                segment_count = 0

        if not notes_text and task.id == 0 and MOCK_DATA_PATH.is_file():
            try:
                mock_data = json.loads(MOCK_DATA_PATH.read_text(encoding="utf-8"))
                if isinstance(mock_data, dict):
                    notes_text = str(mock_data.get("result") or "").strip()
                    sb = mock_data.get("storyboard")
                    if isinstance(sb, list):
                        segment_count = len(sb)
                    if subject == "通用课程":
                        subject = _clean_subject(
                            str(mock_data.get("subject") or "C语言")
                        )
            except (OSError, json.JSONDecodeError):
                pass

        preview_text = (
            payload.board_content.strip() or notes_text
        )[:2500]
        if not preview_text:
            raise HTTPException(
                status_code=400,
                detail="当前课程尚未生成可收藏的笔记内容",
            )

        resolved_title = (
            payload.custom_name.strip()[:80]
            or payload.title.strip()[:80]
            or (task.course_name or "").strip()[:80]
            or extract_fallback_course_name(
                subject=subject,
                notes=notes_text,
                filename=task.filename,
            )
        )
        course_name_value = (task.course_name or "").strip() or resolved_title

        existing = next(
            (
                item
                for item in favorites
                if (item.get("favorite_type") or "board") == "course"
            ),
            None,
        )
        if existing is not None:
            existing.update(
                {
                    "title": resolved_title,
                    "custom_name": resolved_title,
                    "subject": subject,
                    "course_name": course_name_value,
                    "favorite_type": "course",
                    "folder_id": resolved_folder_id,
                    "folder_name": resolved_folder_name,
                    "board_content": preview_text,
                    "note_preview": preview_text,
                    "segment_count": segment_count,
                    "source": "course",
                    "saved_at": saved_at,
                }
            )
            favorite = existing
        else:
            favorite = {
                "favorite_id": f"{task.id}-course-{uuid4().hex[:8]}",
                "task_id": task.id,
                "segment_id": 0,
                "title": resolved_title,
                "custom_name": resolved_title,
                "subject": subject,
                "course_name": course_name_value,
                "favorite_type": "course",
                "folder_id": resolved_folder_id,
                "folder_name": resolved_folder_name,
                "speech_intro": payload.speech_intro.strip()[:800],
                "html_code": "",
                "animation_trigger": "",
                "board_content": preview_text,
                "note_preview": preview_text,
                "segment_count": segment_count,
                "source": "course",
                "saved_at": saved_at,
            }
            favorites.append(favorite)

        task.folder_id = resolved_folder_id
        if not (task.course_name or "").strip():
            task.course_name = course_name_value
    else:
        html_code = _sanitize_board_html(payload.html_code)
        board_content = payload.board_content.strip()[:2000]
        if not html_code and not board_content:
            raise HTTPException(
                status_code=400,
                detail="当前板书没有可收藏的内容",
            )

        resolved_title = (
            payload.custom_name.strip()[:80]
            or payload.title.strip()[:80]
            or (
                f"板书片段 {payload.segment_id}"
                if payload.segment_id
                else "课堂板书"
            )
        )
        trigger = (
            _normalize_trigger(payload.animation_trigger, html_code)
            if html_code
            else ""
        )
        favorite_id = f"{task.id}-{uuid4().hex[:12]}"

        # 同一屏重复收藏时只更新快照与归属文件夹，避免列表出现重复条目
        existing = next(
            (
                item
                for item in favorites
                if (item.get("favorite_type") or "board") == "board"
                and item.get("segment_id") == payload.segment_id
                and item.get("html_code") == html_code
                and item.get("source") == payload.source
            ),
            None,
        )

        if existing is not None:
            existing.update(
                {
                    "title": resolved_title,
                    "custom_name": resolved_title,
                    "subject": subject,
                    "course_name": (task.course_name or "").strip(),
                    "favorite_type": "board",
                    "folder_id": resolved_folder_id,
                    "folder_name": resolved_folder_name,
                    "speech_intro": payload.speech_intro.strip()[:800],
                    "board_content": board_content,
                    "saved_at": saved_at,
                }
            )
            favorite = existing
        else:
            favorite = {
                "favorite_id": favorite_id,
                "task_id": task.id,
                "segment_id": payload.segment_id,
                "title": resolved_title,
                "custom_name": resolved_title,
                "subject": subject,
                "course_name": (task.course_name or "").strip(),
                "favorite_type": "board",
                "folder_id": resolved_folder_id,
                "folder_name": resolved_folder_name,
                "speech_intro": payload.speech_intro.strip()[:800],
                "html_code": html_code[:12000],
                "animation_trigger": trigger,
                "board_content": board_content,
                "source": payload.source.strip()[:24] or "segment",
                "saved_at": saved_at,
            }
            favorites.append(favorite)

    favorites = favorites[-80:]
    task.favorites = json.dumps(favorites, ensure_ascii=False)
    if not task.subject or task.subject == "通用课程":
        task.subject = subject
    task_id_val = task.id
    task_filename_val = task.filename
    task_subject_val = task.subject
    task_course_name_val = task.course_name
    db.commit()

    folder_names = {
        fid: name for fid, name in db.execute(select(Folder.id, Folder.name)).all()
    }
    return {
        "favorite": _enrich_favorite_item(
            favorite,
            task_id=task_id_val,
            filename=task_filename_val,
            task_subject=task_subject_val,
            course_name=task_course_name_val,
            folder_names=folder_names,
        ),
        "count": len(favorites),
        "task_id": task_id_val,
        "folder_id": resolved_folder_id,
        "folder_name": resolved_folder_name,
    }


@router.get("/favorites")
def list_favorites(
    folder_id: int | None = Query(default=None),
    favorite_type: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """返回所有收藏的整门课与单页板书快照，支持按文件夹与类型筛选（列投影跳过大文本列）。"""
    task_rows = db.execute(
        select(
            Task.id,
            Task.filename,
            Task.subject,
            Task.course_name,
            Task.favorites,
        )
        .where(Task.favorites.is_not(None))
        .order_by(Task.id.desc())
        .limit(100)
    ).all()
    folder_names = {
        fid: name for fid, name in db.execute(select(Folder.id, Folder.name)).all()
    }

    clean_type = (
        favorite_type.strip()
        if favorite_type and favorite_type.strip() in ("board", "course")
        else None
    )

    items: list[dict[str, object]] = []
    for row in task_rows:
        for favorite in _parse_list(row.favorites):
            enriched = _enrich_favorite_item(
                favorite,
                task_id=row.id,
                filename=row.filename,
                task_subject=row.subject,
                course_name=row.course_name,
                folder_names=folder_names,
            )
            if clean_type and enriched["favorite_type"] != clean_type:
                continue
            if folder_id is not None:
                if folder_id == -1:
                    if enriched["folder_id"] is not None:
                        continue
                elif enriched["folder_id"] != folder_id:
                    continue
            items.append(enriched)

    items.sort(
        key=lambda item: str(item.get("saved_at") or ""),
        reverse=True,
    )
    return items[:200]


@router.patch("/favorites/{favorite_id}")
def update_favorite(
    favorite_id: str,
    payload: FavoriteUpdateRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """重命名收藏记录或将其移动到指定/新建文件夹。"""
    tasks = db.scalars(
        select(Task)
        .options(
            load_only(
                Task.id,
                Task.filename,
                Task.subject,
                Task.course_name,
                Task.folder_id,
                Task.favorites,
            )
        )
        .where(Task.favorites.is_not(None))
    ).all()

    for task in tasks:
        favorites = _parse_list(task.favorites)
        target = next(
            (
                item
                for item in favorites
                if str(item.get("favorite_id") or "") == favorite_id
            ),
            None,
        )
        if target is None:
            continue

        new_name = (
            payload.custom_name
            if payload.custom_name is not None
            else payload.title
        )
        if new_name is not None:
            clean_name = new_name.strip()[:80]
            if not clean_name:
                raise HTTPException(status_code=400, detail="收藏名称不能为空")
            target["title"] = clean_name
            target["custom_name"] = clean_name

        if (
            payload.clear_folder
            or payload.folder_id is not None
            or (payload.new_folder_name or "").strip()
        ):
            resolved_fid, resolved_fname = _resolve_target_folder(
                db,
                folder_id=payload.folder_id,
                new_folder_name=payload.new_folder_name,
                clear_folder=payload.clear_folder,
            )
            target["folder_id"] = resolved_fid
            target["folder_name"] = resolved_fname
            if (target.get("favorite_type") or "board") == "course":
                task.folder_id = resolved_fid

        task.favorites = json.dumps(favorites, ensure_ascii=False)
        task_id_val = task.id
        task_filename_val = task.filename
        task_subject_val = task.subject
        task_course_name_val = task.course_name
        db.commit()

        folder_names = {
            fid: name for fid, name in db.execute(select(Folder.id, Folder.name)).all()
        }
        return {
            "updated": True,
            "favorite": _enrich_favorite_item(
                target,
                task_id=task_id_val,
                filename=task_filename_val,
                task_subject=task_subject_val,
                course_name=task_course_name_val,
                folder_names=folder_names,
            ),
        }

    raise HTTPException(status_code=404, detail="收藏不存在")


@router.delete("/favorites/{favorite_id}")
def delete_favorite(
    favorite_id: str,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """删除一条收藏。"""
    tasks = db.scalars(
        select(Task)
        .options(load_only(Task.id, Task.favorites))
        .where(Task.favorites.is_not(None))
    ).all()

    for task in tasks:
        favorites = _parse_list(task.favorites)
        remaining = [
            item
            for item in favorites
            if str(item.get("favorite_id") or "") != favorite_id
        ]
        if len(remaining) != len(favorites):
            task.favorites = json.dumps(remaining, ensure_ascii=False)
            db.commit()
            return {"deleted": True, "favorite_id": favorite_id}

    raise HTTPException(status_code=404, detail="收藏不存在")


@router.post("/tasks/{task_id}/wrong_questions")
def record_wrong_question(
    task_id: int,
    payload: WrongQuestionRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """记录一道错题，供下次生成课件时做个性化薄弱点引入。"""
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="题目不能为空")

    subject = _clean_subject(payload.subject)
    task = _ensure_task(db, task_id, subject, MOCK_TASK_FILENAME)
    wrong_questions = _parse_list(task.wrong_questions)

    existing = next(
        (
            item
            for item in wrong_questions
            if item.get("question") == question
            and item.get("segment_id") == payload.segment_id
        ),
        None,
    )

    item = {
        "question": question[:300],
        "options": [
            str(option).strip()[:160]
            for option in payload.options
            if str(option).strip()
        ][:4],
        "correct_answer": payload.correct_answer.strip().upper()[:1],
        "chosen_answer": payload.chosen_answer.strip().upper()[:1],
        "topic": payload.topic.strip()[:120],
        "segment_id": payload.segment_id,
        "subject": subject,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }

    if existing is not None:
        existing.update(item)
    else:
        wrong_questions.append(item)

    wrong_questions = wrong_questions[-100:]
    task.wrong_questions = json.dumps(
        wrong_questions, ensure_ascii=False
    )

    # 同步双写至 MistakeRecord 追踪表并按多维权重引擎累加错次与重算权重
    options_list = item["options"] if isinstance(item["options"], list) else []
    topic_text = str(item.get("topic") or "").strip()
    chosen_text = str(item.get("chosen_answer") or "").strip()
    correct_text = str(item.get("correct_answer") or "").strip()
    analysis_parts = []
    if topic_text:
        analysis_parts.append(f"考点：{topic_text}")
    if chosen_text or correct_text:
        analysis_parts.append(
            f"随堂错选 {chosen_text or '未作答'}，正确答案 {correct_text or '待核实'}"
        )
    error_analysis = "；".join(analysis_parts) or "随堂小测错题，建议巩固相关概念与变式应用"

    target_record = record_question_attempt(
        db,
        question=str(item["question"]),
        subject=subject,
        is_correct=False,
        options=[str(opt) for opt in options_list],
        user_answer=chosen_text,
        correct_answer=correct_text,
        error_analysis=error_analysis,
        source="quiz",
        task_id=task.id,
        difficulty=payload.difficulty,
        is_hard=payload.is_hard,
        is_error_prone=payload.is_error_prone,
        knowledge_point=topic_text,
        knowledge_points=payload.knowledge_points,
    )

    db.commit()
    db.refresh(target_record)
    background_tasks.add_task(tag_mistake_records_task, [target_record.id])

    return {
        "saved": True,
        "count": len(wrong_questions),
        "weak_point": item,
        "weight": round(float(target_record.weight or 1.0), 2),
        "wrong_count": int(target_record.wrong_count or 0),
    }


@router.get("/wrong_questions")
def list_wrong_questions(
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """返回所有已记录的随堂错题，按记录时间倒序，便于错题重看复习（列投影跳过大文本列）。"""
    task_rows = db.execute(
        select(Task.id, Task.filename, Task.subject, Task.wrong_questions)
        .where(Task.wrong_questions.is_not(None))
        .order_by(Task.id.desc())
        .limit(100)
    ).all()

    items: list[dict[str, object]] = []
    for row in task_rows:
        for idx, wrong in enumerate(_parse_list(row.wrong_questions)):
            items.append(
                {
                    **wrong,
                    "task_id": row.id,
                    "filename": row.filename,
                    "subject": str(wrong.get("subject") or row.subject or "通用课程"),
                    "wrong_id": f"{row.id}-{wrong.get('segment_id', 0)}-{idx}",
                }
            )

    items.sort(
        key=lambda item: str(item.get("created_at") or ""),
        reverse=True,
    )
    return items[:100]
