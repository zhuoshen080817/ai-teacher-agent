"""模拟考试组卷、批改交卷与 MistakeRecord 错题追踪接口。"""

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.exam import Exam, MistakeRecord
from app.services.exam_service import (
    backfill_legacy_mistakes,
    generate_exam_for_course,
    generate_mistake_practice_exam,
    grade_and_submit_exam,
    serialize_exam,
    serialize_mistake,
)
from app.services.weak_point_service import tag_mistake_records_task

logger = logging.getLogger(__name__)

router = APIRouter(tags=["exam"])


class ExamGenerateRequest(BaseModel):
    exam_type: str = "单元测试"
    task_ids: list[int] = Field(default_factory=list)
    task_id: int | None = None
    subject: str | None = None


class MistakePracticeRequest(BaseModel):
    subject: str | None = None
    mistake_ids: list[int] | None = None
    limit: int = 20


class ExamSubmitRequest(BaseModel):
    answers: dict[str, str] = Field(default_factory=dict)


@router.post("/exam/generate")
def generate_exam(
    payload: ExamGenerateRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """根据考试类型（单元测试/期中/期末/考研模拟）与所选课程笔记生成试卷并落库。"""
    target_ids = list(payload.task_ids)
    if payload.task_id is not None and payload.task_id not in target_ids:
        target_ids.append(payload.task_id)

    try:
        exam = generate_exam_for_course(
            db,
            exam_type=payload.exam_type,
            task_ids=target_ids,
            subject_hint=payload.subject or "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("模拟考试组卷失败")
        raise HTTPException(
            status_code=502,
            detail=f"组卷服务暂时不可用：{exc}",
        ) from exc

    return serialize_exam(exam, include_questions=True)


@router.post("/exam/practice_mistakes")
def practice_mistakes(
    payload: MistakePracticeRequest | None = None,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """提取用户历史 MistakeRecord，生成 5 道针对性变式题并存入 Exam 表。"""
    req = payload or MistakePracticeRequest()
    try:
        exam = generate_mistake_practice_exam(
            db,
            subject=req.subject,
            mistake_ids=req.mistake_ids,
            limit=req.limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("错题变式组卷失败")
        raise HTTPException(
            status_code=502,
            detail=f"错题变式生成失败：{exc}",
        ) from exc

    return serialize_exam(exam, include_questions=True)


@router.get("/exams")
def list_exams(
    limit: int = Query(default=50, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """倒序返回历史模拟试卷列表。"""
    exams = db.scalars(
        select(Exam).order_by(Exam.id.desc()).limit(limit)
    ).all()
    return [serialize_exam(exam, include_questions=False) for exam in exams]


@router.get("/exam/{exam_id}")
def get_exam(
    exam_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """获取单份试卷全部试题与作答结果。"""
    exam = db.get(Exam, exam_id)
    if exam is None:
        raise HTTPException(status_code=404, detail="试卷不存在")
    return serialize_exam(exam, include_questions=True)


@router.post("/exam/{exam_id}/submit")
def submit_exam(
    exam_id: int,
    payload: ExamSubmitRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """提交模拟试卷：判分并自动把错题追加至 MistakeRecord 表，同时后台异步错因打标。"""
    exam = db.get(Exam, exam_id)
    if exam is None:
        raise HTTPException(status_code=404, detail="试卷不存在")
    try:
        result = grade_and_submit_exam(db, exam, payload.answers)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    new_mistakes = result.get("new_mistakes")
    if isinstance(new_mistakes, list):
        new_ids = [
            int(item["id"])
            for item in new_mistakes
            if isinstance(item, dict) and isinstance(item.get("id"), int)
        ]
        if new_ids:
            background_tasks.add_task(tag_mistake_records_task, new_ids)

    return result


@router.get("/mistakes")
def list_mistakes(
    subject: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """查询 MistakeRecord 错题记录列表（首次自动幂等回填历史随堂错题）。"""
    backfill_legacy_mistakes(db)
    query = select(MistakeRecord).order_by(MistakeRecord.id.desc())
    if subject and subject.strip() and subject.strip() != "全部科目":
        query = query.where(MistakeRecord.subject == subject.strip())

    records = db.scalars(query.limit(limit)).all()
    return [serialize_mistake(record) for record in records]


@router.delete("/mistakes/{mistake_id}")
def delete_mistake(
    mistake_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """移除已掌握的错题记录。"""
    record = db.get(MistakeRecord, mistake_id)
    if record is None:
        raise HTTPException(status_code=404, detail="错题记录不存在")
    db.delete(record)
    db.commit()
    return {"deleted": True, "id": mistake_id}
