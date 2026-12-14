"""模拟考试组卷、批改交卷与 MistakeRecord 错题追踪接口。"""

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, defer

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
from app.services.weight_engine import record_question_attempt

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


class RecordAnswerRequest(BaseModel):
    question: str
    subject: str = "通用课程"
    is_correct: bool
    options: list[str] = Field(default_factory=list)
    user_answer: str = ""
    correct_answer: str = ""
    error_analysis: str = ""
    difficulty: str = ""
    is_hard: bool | None = None
    is_error_prone: bool | None = None
    knowledge_point: str = ""
    knowledge_points: list[str] = Field(default_factory=list)
    task_id: int | None = None
    source: str = "exam"
    source_record_id: int | None = None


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
        select(Exam)
        .options(defer(Exam.questions_json))
        .order_by(Exam.id.desc())
        .limit(limit)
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


@router.post("/exam/record_answer")
def record_single_answer(
    payload: RecordAnswerRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """记录单题作答结果并实时更新数据库权重与错/对次数。"""
    try:
        record = record_question_attempt(
            db,
            question=payload.question,
            subject=payload.subject,
            is_correct=payload.is_correct,
            options=payload.options,
            user_answer=payload.user_answer,
            correct_answer=payload.correct_answer,
            error_analysis=payload.error_analysis,
            source=payload.source,
            task_id=payload.task_id,
            difficulty=payload.difficulty,
            is_hard=payload.is_hard,
            is_error_prone=payload.is_error_prone,
            knowledge_point=payload.knowledge_point,
            knowledge_points=payload.knowledge_points,
            source_record_id=payload.source_record_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    db.commit()
    db.refresh(record)
    if not payload.is_correct:
        background_tasks.add_task(tag_mistake_records_task, [record.id])

    return {
        "saved": True,
        "record": serialize_mistake(record),
    }


@router.get("/mistakes")
def list_mistakes(
    subject: str | None = Query(default=None),
    only_wrong: bool = Query(default=False),
    limit: int = Query(default=100, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """查询 MistakeRecord 题库与错题记录列表，按多维权重降序排列。"""
    backfill_legacy_mistakes(db)
    query = select(MistakeRecord).order_by(
        MistakeRecord.weight.desc(),
        MistakeRecord.wrong_count.desc(),
        MistakeRecord.updated_at.desc(),
        MistakeRecord.id.desc(),
    )
    if subject and subject.strip() and subject.strip() != "全部科目":
        query = query.where(MistakeRecord.subject == subject.strip())
    if only_wrong:
        query = query.where(MistakeRecord.wrong_count > 0)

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
