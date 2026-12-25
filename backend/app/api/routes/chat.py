"""智能助手对话接口。"""

import json
import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes.task import build_materials_context_text
from app.database import get_db
from app.models.task import Task
from app.services.audio_processing import generate_remedial_segment
from app.services.chat_service import (
    ask_teacher,
    chat_with_context,
    companion_chat,
    explain_again,
    quiz_feedback,
    stream_explain_again,
    stream_quiz_feedback,
    teacher_cue,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["chat"])


class ChatRequest(BaseModel):
    message: str
    subject: str = "通用课程"
    note_context: str | None = None
    task_id: int | None = None


class CompanionChatRequest(BaseModel):
    message: str
    subject: str = "通用课程"
    note_context: str | None = None
    lecture_context: str | None = None
    history: list[dict[str, str]] | None = None
    escalate_enabled: bool = True
    task_id: int | None = None


class RemedialRequest(BaseModel):
    question: str
    focus: str = ""
    subject: str = "通用课程"
    lecture_context: str | None = None
    note_context: str | None = None
    task_id: int | None = None


class QuizRemedialRequest(BaseModel):
    question: str
    options: list[str] = []
    correct_answer: str = ""
    chosen_answer: str = ""
    subject: str = "通用课程"
    lecture_context: str | None = None
    note_context: str | None = None
    task_id: int | None = None


class AskTeacherRequest(BaseModel):
    user_question: str
    context: str | None = None
    subject: str = "通用课程"
    task_id: int | None = None


def _merge_task_materials_context(
    db: Session,
    task_id: int | None,
    base_context: str | None,
) -> str | None:
    """若请求携带有效 task_id，自动合入该课程持久化的补充课件与板书资料上下文。"""
    base_clean = (base_context or "").strip()
    if task_id is None or task_id <= 0:
        return base_clean or None

    row = db.execute(
        select(Task.ppt_context, Task.image_context).where(Task.id == task_id)
    ).first()
    if row is None:
        return base_clean or None

    materials_text = build_materials_context_text(
        row.ppt_context,
        row.image_context,
        max_chars=6000,
    )
    if not materials_text:
        return base_clean or None

    if materials_text[:80] in base_clean:
        return base_clean or None

    if not base_clean:
        return materials_text
    return f"{base_clean}\n\n## 课程补充课件与板书资料\n{materials_text}"


class ExplainAgainRequest(BaseModel):
    board_content: str = ""
    step_speech: str = ""
    subject: str = "通用课程"


class QuizFeedbackRequest(BaseModel):
    question: str
    options: list[str]
    correct_answer: str
    chosen_answer: str = ""
    kind: str
    subject: str = "通用课程"
    retry_count: int = 0
    previous_explanation: str = ""


class TeacherCueRequest(BaseModel):
    event: str
    context: str | None = None
    subject: str = "通用课程"


@router.post("/chat")
def chat(
    payload: ChatRequest,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="消息内容不能为空")

    if len(message) > 2000:
        raise HTTPException(
            status_code=400,
            detail="单条消息不能超过 2000 个字符",
        )

    merged_note_context = _merge_task_materials_context(
        db, payload.task_id, payload.note_context
    )

    try:
        reply = chat_with_context(
            message=message,
            subject=payload.subject.strip() or "通用课程",
            note_context=merged_note_context,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 对话服务异常统一返回 502
        logger.exception("对话服务调用失败")
        raise HTTPException(
            status_code=502,
            detail="对话服务暂时不可用，请稍后再试",
        ) from exc

    return {"reply": reply}


@router.post("/companion_chat")
def companion_chat_route(
    payload: CompanionChatRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """左侧伴读小助手：回答基础问题，必要时替学生向主讲老师举手。"""
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="消息内容不能为空")
    if len(message) > 2000:
        raise HTTPException(
            status_code=400,
            detail="单条消息不能超过 2000 个字符",
        )

    merged_note_context = _merge_task_materials_context(
        db, payload.task_id, payload.note_context
    )

    try:
        result = companion_chat(
            message=message,
            subject=payload.subject.strip() or "通用课程",
            note_context=merged_note_context,
            lecture_context=payload.lecture_context,
            history=payload.history,
            escalate_enabled=payload.escalate_enabled,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 伴读服务异常统一返回 502
        logger.exception("伴读小助手调用失败")
        raise HTTPException(
            status_code=502,
            detail="伴读小助手暂时不可用，请稍后再试",
        ) from exc

    result["agent"] = "companion"
    return result


@router.post("/teacher_remedial")
def teacher_remedial_route(
    payload: RemedialRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """伴读举手后，主讲老师针对薄弱点重新生成一页动态板书与讲解。"""
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="学生问题不能为空")
    if len(question) > 2000:
        raise HTTPException(
            status_code=400,
            detail="学生问题不能超过 2000 个字符",
        )

    merged_note_context = (
        _merge_task_materials_context(db, payload.task_id, payload.note_context) or ""
    )

    try:
        segment = generate_remedial_segment(
            question=question,
            focus=payload.focus.strip(),
            subject=payload.subject.strip() or "通用课程",
            lecture_context=(payload.lecture_context or "").strip(),
            note_context=merged_note_context,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 补救板书生成异常统一返回 502
        logger.exception("主讲补救板书生成失败")
        raise HTTPException(
            status_code=502,
            detail="主讲老师暂时无法生成补救板书，请稍后再试",
        ) from exc

    return {**segment, "agent": "teacher"}


@router.post("/quiz_remedial")
def quiz_remedial_route(
    payload: QuizRemedialRequest,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """学生答错随堂小测后，主讲老师用更耐心、更拆解的方式重讲。"""
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="题目不能为空")

    options = [
        option.strip() for option in payload.options if option.strip()
    ][:4]
    option_lines = "\n".join(
        f"{chr(65 + index)}. {option}"
        for index, option in enumerate(options)
    )
    correct = payload.correct_answer.strip().upper()
    chosen = payload.chosen_answer.strip().upper()
    question_text = (
        f"{question}\n"
        f"选项：\n{option_lines or '（无）'}\n"
        f"正确答案：{correct or '未知'}\n"
        f"学生选择：{chosen or '未作答'}"
    )
    focus = f"错题拆解：{question[:60]}"
    merged_note_context = (
        _merge_task_materials_context(db, payload.task_id, payload.note_context) or ""
    )

    try:
        segment = generate_remedial_segment(
            question=question_text,
            focus=focus,
            subject=payload.subject.strip() or "通用课程",
            lecture_context=(payload.lecture_context or "").strip(),
            note_context=merged_note_context,
            source="quiz",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 错题补救生成异常统一返回 502
        logger.exception("错题补救板书生成失败")
        raise HTTPException(
            status_code=502,
            detail="主讲老师暂时无法生成错题讲解，请稍后再试",
        ) from exc

    return {**segment, "agent": "teacher"}


@router.post("/ask_teacher")
def ask_teacher_route(
    payload: AskTeacherRequest,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """直播间举手打断：识别意图并生成简短语音回答。"""
    question = payload.user_question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="问题内容不能为空")

    if len(question) > 1000:
        raise HTTPException(
            status_code=400,
            detail="单次提问不能超过 1000 个字符",
        )

    merged_context = (
        _merge_task_materials_context(db, payload.task_id, payload.context) or ""
    )

    try:
        result = ask_teacher(
            user_question=question,
            context=merged_context,
            subject=payload.subject.strip() or "通用课程",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 答疑服务异常统一返回 502
        logger.exception("直播间答疑服务调用失败")
        raise HTTPException(
            status_code=502,
            detail="答疑服务暂时不可用，请稍后再试",
        ) from exc

    return result


@router.post("/explain_again")
def explain_again_route(payload: ExplainAgainRequest) -> dict[str, str]:
    """学生点「没听懂，再讲讲」：换一种更通俗的讲法重新解释当前步骤。"""
    board_content = payload.board_content.strip()
    step_speech = payload.step_speech.strip()
    if not board_content and not step_speech:
        raise HTTPException(
            status_code=400,
            detail="缺少当前板书或讲解内容，无法重新解释",
        )

    try:
        explanation = explain_again(
            board_content=board_content,
            step_speech=step_speech,
            subject=payload.subject.strip() or "通用课程",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 重讲服务异常统一返回 502
        logger.exception("重新解释服务调用失败")
        raise HTTPException(
            status_code=502,
            detail="重新解释服务暂时不可用，请稍后再试",
        ) from exc

    return {"explanation": explanation}


def _sse_pack(payload: dict[str, object]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.post("/explain_again/stream")
def explain_again_stream_route(payload: ExplainAgainRequest) -> StreamingResponse:
    """流式极简重讲（SSE）：首字秒出，供前端实时打字机与首句跟播 TTS。"""
    board_content = payload.board_content.strip()
    step_speech = payload.step_speech.strip()
    if not board_content and not step_speech:
        raise HTTPException(
            status_code=400,
            detail="缺少当前板书或讲解内容，无法重新解释",
        )

    subject = payload.subject.strip() or "通用课程"

    def event_gen():
        chunks: list[str] = []
        try:
            for piece in stream_explain_again(
                board_content=board_content,
                step_speech=step_speech,
                subject=subject,
            ):
                chunks.append(piece)
                yield _sse_pack({"type": "delta", "text": piece})
            full_text = "".join(chunks).strip()
            if not full_text:
                yield _sse_pack({"type": "error", "detail": "重新解释返回为空"})
                return
            yield _sse_pack({"type": "done", "text": full_text})
        except Exception as exc:  # noqa: BLE001 SSE 内异常转事件通知前端
            logger.exception("流式重新解释调用失败")
            yield _sse_pack(
                {"type": "error", "detail": str(exc) or "重新解释服务暂时不可用"}
            )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/quiz_feedback")
def quiz_feedback_route(payload: QuizFeedbackRequest) -> dict[str, str]:
    """随堂小测作答后的现场反馈，由大模型根据答题情况动态生成。"""
    kind = payload.kind.strip().lower()
    if kind not in {"correct", "wrong", "guess"}:
        raise HTTPException(status_code=400, detail="答题情况不合法")

    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="题目不能为空")

    try:
        reply = quiz_feedback(
            question=question,
            options=[option.strip() for option in payload.options if option.strip()],
            correct_answer=payload.correct_answer.strip().upper(),
            chosen_answer=payload.chosen_answer.strip().upper(),
            kind=kind,
            subject=payload.subject.strip() or "通用课程",
            retry_count=max(0, payload.retry_count),
            previous_explanation=payload.previous_explanation.strip(),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 反馈服务异常统一返回 502
        logger.exception("随堂小测反馈生成失败")
        raise HTTPException(
            status_code=502,
            detail="随堂小测反馈暂时不可用，请稍后再试",
        ) from exc

    return {"reply": reply}


@router.post("/quiz_feedback/stream")
def quiz_feedback_stream_route(payload: QuizFeedbackRequest) -> StreamingResponse:
    """流式随堂小测反馈（SSE）：实现极速首字与逐句跟播。"""
    kind = payload.kind.strip().lower()
    if kind not in {"correct", "wrong", "guess"}:
        raise HTTPException(status_code=400, detail="答题情况不合法")

    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="题目不能为空")

    options = [option.strip() for option in payload.options if option.strip()]
    correct_answer = payload.correct_answer.strip().upper()
    chosen_answer = payload.chosen_answer.strip().upper()
    subject = payload.subject.strip() or "通用课程"
    retry_count = max(0, payload.retry_count)
    previous_explanation = payload.previous_explanation.strip()

    def event_gen():
        chunks: list[str] = []
        try:
            for piece in stream_quiz_feedback(
                question=question,
                options=options,
                correct_answer=correct_answer,
                chosen_answer=chosen_answer,
                kind=kind,
                subject=subject,
                retry_count=retry_count,
                previous_explanation=previous_explanation,
            ):
                chunks.append(piece)
                yield _sse_pack({"type": "delta", "text": piece})
            full_text = "".join(chunks).strip()
            if not full_text:
                yield _sse_pack({"type": "error", "detail": "随堂反馈返回为空"})
                return
            yield _sse_pack({"type": "done", "text": full_text})
        except Exception as exc:  # noqa: BLE001
            logger.exception("流式随堂反馈调用失败")
            yield _sse_pack(
                {"type": "error", "detail": str(exc) or "随堂反馈暂时不可用"}
            )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/teacher_cue")
def teacher_cue_route(payload: TeacherCueRequest) -> dict[str, str]:
    """直播现场串场语（举手问候 / 继续确认），每次由大模型换着说。"""
    event = payload.event.strip().lower()
    if event not in {"interrupt", "resume"}:
        raise HTTPException(status_code=400, detail="串场事件类型不合法")

    try:
        text = teacher_cue(
            event=event,
            context=(payload.context or "").strip(),
            subject=payload.subject.strip() or "通用课程",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    return {"text": text}
