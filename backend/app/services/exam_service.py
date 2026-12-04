"""模拟考试组卷、错题追踪回填、批改与变式题生成服务。"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models.exam import Exam, MistakeRecord
from app.models.task import Task
from app.services.llm_service import llm_complete

logger = logging.getLogger(__name__)

MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"
MAX_EXAM_NOTES_CHARS = 16000
OPTION_LETTERS = ("A", "B", "C", "D")


@dataclass(frozen=True)
class ExamTypeProfile:
    key: str
    target_count: int
    min_count: int
    max_count: int
    difficulty_label: str
    instruction: str


EXAM_TYPE_PROFILES: dict[str, ExamTypeProfile] = {
    "单元测试": ExamTypeProfile(
        key="单元测试",
        target_count=5,
        min_count=5,
        max_count=6,
        difficulty_label="基础巩固",
        instruction=(
            "这是【单元测试】，请生成 5 道基础巩固单选题，紧扣核心定义、"
            "基本语法/公式及最常见的入门误区，难度循序渐进。"
        ),
    ),
    "期中考试": ExamTypeProfile(
        key="期中考试",
        target_count=7,
        min_count=5,
        max_count=8,
        difficulty_label="阶段综合",
        instruction=(
            "这是【期中考试】，请生成 7 道阶段综合单选题，注重多知识点串联、"
            "易混概念辨析以及中等复杂度的代码或推理分析。"
        ),
    ),
    "期末考试": ExamTypeProfile(
        key="期末考试",
        target_count=10,
        min_count=5,
        max_count=10,
        difficulty_label="全面覆盖",
        instruction=(
            "这是【期末考试】，题量大且要求全面覆盖！请生成 10 道高质量单选题，"
            "完整囊括课程全部核心章节、重难点推导、典型期末陷阱与综合应用。"
        ),
    ),
    "考研模拟": ExamTypeProfile(
        key="考研模拟",
        target_count=8,
        min_count=5,
        max_count=10,
        difficulty_label="高难拔高",
        instruction=(
            "这是【考研模拟】，题目难度要深！请生成 8 道考研专业课压轴级单选题，"
            "重点考察底层原理剖析、极端边界条件、反例辨析与高迷惑性干扰项设计。"
        ),
    ),
}

_EXAM_TYPE_ALIASES: dict[str, str] = {
    "unit": "单元测试",
    "unit_test": "单元测试",
    "midterm": "期中考试",
    "final": "期末考试",
    "kaoyan": "考研模拟",
    "postgraduate": "考研模拟",
}


def format_utc_iso(dt: datetime | None) -> str:
    """标准化数据库时间为带 +00:00 时区的 UTC ISO 字符串。"""
    if dt is None:
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    normalized = (
        dt.replace(tzinfo=timezone.utc)
        if dt.tzinfo is None
        else dt.astimezone(timezone.utc)
    )
    return normalized.isoformat(timespec="seconds")


def resolve_exam_type_profile(exam_type: str) -> ExamTypeProfile:
    """规范化考试类型并返回对应命题画像。"""
    raw = (exam_type or "").strip()
    canonical = _EXAM_TYPE_ALIASES.get(raw.lower(), raw)
    profile = EXAM_TYPE_PROFILES.get(canonical)
    if profile is None:
        supported = "、".join(EXAM_TYPE_PROFILES.keys())
        raise ValueError(f"不支持的考试类型「{raw}」，可选：{supported}")
    return profile


def _parse_json_list(raw: str | None) -> list[dict[str, object]]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def _parse_str_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [str(item).strip() for item in data if str(item).strip()]


def _parse_int_list(raw: str | None) -> list[int]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    result: list[int] = []
    for item in data:
        try:
            result.append(int(item))
        except (TypeError, ValueError):
            continue
    return result


def backfill_legacy_mistakes(db: Session) -> int:
    """幂等将历史 Task.wrong_questions 中的随堂错题回填到 MistakeRecord 表。"""
    tasks = db.scalars(
        select(Task)
        .where(Task.wrong_questions.is_not(None))
        .order_by(Task.id.desc())
        .limit(100)
    ).all()

    existing_keys = {
        (row[0], row[1])
        for row in db.execute(
            select(MistakeRecord.task_id, MistakeRecord.question)
        ).all()
    }

    inserted = 0
    for task in tasks:
        for item in _parse_json_list(task.wrong_questions):
            question = str(item.get("question") or "").strip()
            if not question:
                continue
            key = (task.id, question)
            if key in existing_keys:
                continue

            options = [
                str(opt).strip()
                for opt in (item.get("options") or [])
                if str(opt).strip()
            ][:4]
            chosen = str(item.get("chosen_answer") or "").strip().upper()[:1]
            correct = str(item.get("correct_answer") or "").strip().upper()[:1]
            topic = str(item.get("topic") or "").strip()
            subject = str(item.get("subject") or task.subject or "通用课程").strip()

            parts: list[str] = []
            if topic:
                parts.append(f"考点：{topic}")
            if chosen or correct:
                parts.append(
                    f"随堂错选 {chosen or '未作答'}，正确答案 {correct or '待核实'}"
                )
            analysis = "；".join(parts) or "历史随堂测验错题，建议巩固相关知识点"

            db.add(
                MistakeRecord(
                    task_id=task.id,
                    subject=subject or "通用课程",
                    question=question,
                    options_json=json.dumps(options, ensure_ascii=False),
                    user_answer=chosen,
                    correct_answer=correct,
                    error_analysis=analysis,
                    source="quiz",
                )
            )
            existing_keys.add(key)
            inserted += 1

    if inserted > 0:
        db.commit()
        logger.info("[EXAM] 已自动回填 %s 条历史随堂错题到 MistakeRecord", inserted)
    return inserted


def collect_course_notes(
    db: Session,
    task_ids: list[int],
    subject_hint: str = "",
) -> tuple[str, str, list[int]]:
    """提取所选历史课程任务的笔记全文与科目名。"""
    unique_ids: list[int] = []
    for tid in task_ids:
        if tid not in unique_ids:
            unique_ids.append(tid)

    if not unique_ids:
        raise ValueError("请至少选择一节已完成的课程再开始组卷")

    note_sections: list[str] = []
    subjects: list[str] = []
    valid_ids: list[int] = []

    for tid in unique_ids:
        if tid == 0:
            if not MOCK_DATA_PATH.is_file():
                continue
            try:
                mock_data = json.loads(MOCK_DATA_PATH.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            mock_notes = str(mock_data.get("result") or "").strip()
            mock_subject = str(mock_data.get("subject") or "C语言").strip()
            mock_name = str(mock_data.get("filename") or "演示课程").strip()
            if mock_notes:
                note_sections.append(f"【课程 {mock_subject} - {mock_name}】\n{mock_notes}")
                subjects.append(mock_subject)
                valid_ids.append(0)
            continue

        task = db.get(Task, tid)
        if task is None:
            continue
        notes_text = (task.result or "").strip()
        if not notes_text:
            continue
        task_subj = (task.subject or "通用课程").strip()
        note_sections.append(
            f"【课程 #{task.id} · {task_subj} · {task.filename}】\n{notes_text}"
        )
        if task_subj and task_subj != "通用课程":
            subjects.append(task_subj)
        valid_ids.append(task.id)

    if not note_sections:
        raise ValueError("所选课程尚未生成可用的课堂笔记，请先选择已完成课程")

    combined = "\n\n---\n\n".join(note_sections)
    if len(combined) > MAX_EXAM_NOTES_CHARS:
        combined = combined[:MAX_EXAM_NOTES_CHARS] + "\n…（后续笔记已截断）"

    resolved_subject = (
        subject_hint.strip()
        or (subjects[0] if len(set(subjects)) == 1 else "综合复习" if subjects else "通用课程")
    )
    return combined, resolved_subject, valid_ids


def _extract_json_array_payload(raw_text: str) -> list[dict[str, object]]:
    """从大模型返回文本中容错抽取题目 JSON 数组。"""
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```\s*$", "", cleaned)

    candidates: list[str] = [cleaned]
    start_arr = cleaned.find("[")
    end_arr = cleaned.rfind("]")
    if start_arr != -1 and end_arr > start_arr:
        candidates.append(cleaned[start_arr : end_arr + 1])

    start_obj = cleaned.find("{")
    end_obj = cleaned.rfind("}")
    if start_obj != -1 and end_obj > start_obj:
        candidates.append(cleaned[start_obj : end_obj + 1])

    for text_candidate in candidates:
        try:
            parsed = json.loads(text_candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, list):
            return [item for item in parsed if isinstance(item, dict)]
        if isinstance(parsed, dict):
            for key in ("questions", "items", "exam", "data"):
                nested = parsed.get(key)
                if isinstance(nested, list):
                    return [item for item in nested if isinstance(item, dict)]

    raise ValueError("大模型未能返回有效的试卷 JSON 题目列表")


def _normalize_option_text(option_raw: str, letter: str) -> str:
    text = re.sub(r"\s+", " ", option_raw).strip()
    prefix_match = re.match(r"^[A-Da-d]\s*[.、:：)\]]\s*(.+)$", text)
    body = prefix_match.group(1).strip() if prefix_match else text
    return f"{letter}. {body}"


def _extract_correct_letter(raw_answer: str, normalized_options: list[str]) -> str:
    ans = raw_answer.strip().upper()
    letter_match = re.match(r"^([A-D])(?:\b|[.、:：)\]])?", ans)
    if letter_match:
        return letter_match.group(1)

    for idx, opt in enumerate(normalized_options):
        body = opt[3:].strip().lower()
        if raw_answer.strip().lower() and raw_answer.strip().lower() in body:
            return OPTION_LETTERS[idx]
    return "A"


def _normalize_exam_questions(
    raw_text: str,
    *,
    min_count: int,
    max_count: int,
    default_topic: str = "",
    default_difficulty: str = "中等",
) -> list[dict[str, object]]:
    raw_items = _extract_json_array_payload(raw_text)
    normalized: list[dict[str, object]] = []

    for item in raw_items:
        question = re.sub(r"\s+", " ", str(item.get("question") or "")).strip()
        if not question:
            continue

        raw_options = item.get("options")
        if not isinstance(raw_options, list) or len(raw_options) < 4:
            continue

        options = [
            _normalize_option_text(str(raw_options[idx]), OPTION_LETTERS[idx])
            for idx in range(4)
        ]
        if any(len(opt) <= 3 for opt in options):
            continue

        correct_answer = _extract_correct_letter(
            str(item.get("correct_answer") or item.get("answer") or "A"),
            options,
        )
        explanation = re.sub(
            r"\s+", " ", str(item.get("explanation") or item.get("analysis") or "")
        ).strip()
        if not explanation:
            explanation = f"本题考查核心概念掌握情况，正确答案为 {correct_answer}。"

        knowledge_point = (
            str(item.get("knowledge_point") or item.get("topic") or default_topic)
            .strip()[:80]
            or "综合应用"
        )
        difficulty = (
            str(item.get("difficulty") or default_difficulty).strip()[:20]
            or default_difficulty
        )

        normalized.append(
            {
                "id": len(normalized) + 1,
                "question": question,
                "options": options,
                "correct_answer": correct_answer,
                "explanation": explanation,
                "knowledge_point": knowledge_point,
                "difficulty": difficulty,
            }
        )
        if len(normalized) >= max_count:
            break

    if len(normalized) < min_count:
        raise ValueError(
            f"生成有效试题数量不足（需要至少 {min_count} 题，实际仅解析出 {len(normalized)} 题）"
        )

    return normalized


def _build_course_exam_prompt(
    profile: ExamTypeProfile,
    subject: str,
    notes: str,
) -> str:
    return (
        f"请作为资深命题教师，围绕课程【{subject}】的全部笔记生成一份{profile.key}试卷。\n"
        f"命题要求：{profile.instruction}\n\n"
        "严格输出规范：\n"
        f"1. 请输出严格的 JSON 数组，必须包含 {profile.target_count} 道高质量单项选择题"
        f"（不少于 {profile.min_count} 道、不超过 {profile.max_count} 道）。\n"
        "2. 每道题必须包含以下字段：\n"
        '   - "question": string，题干清晰准确，保留 `*p`、`&a`、`->` 等代码或公式符号。\n'
        '   - "options": string[4]，严格 4 个选项，格式为 "A. ..."、"B. ..."、"C. ..."、"D. ..."。\n'
        '   - "correct_answer": string，仅填 "A" / "B" / "C" / "D" 之一。\n'
        '   - "explanation": string，1~3 句解析，说明正确选项依据与干扰项错因。\n'
        '   - "knowledge_point": string，对应的核心考点名称。\n'
        f'   - "difficulty": string，标明难度级别（如 "{profile.difficulty_label}"）。\n'
        "3. 直接返回合法 JSON 数组，不要输出任何额外解释或 Markdown 围栏。\n\n"
        "课程笔记内容如下：\n"
        f"{notes}"
    )


def _build_mistake_practice_prompt(mistakes: list[MistakeRecord]) -> str:
    lines: list[str] = []
    for idx, record in enumerate(mistakes, start=1):
        lines.append(
            f"{idx}. 【{record.subject}】原题：{record.question}\n"
            f"   用户错误作答：{record.user_answer or '未作答'} | "
            f"正确答案：{record.correct_answer or '待核实'}\n"
            f"   错因记录：{record.error_analysis or '知识点理解混淆'}"
        )

    mistake_summary = "\n".join(lines)
    return (
        "针对用户常犯的错误，生成 5 道针对性的变式题进行巩固。\n\n"
        "命题要求：\n"
        "1. 仔细剖析下方错题中暴露的薄弱点、概念混淆或代码细节盲区。\n"
        "2. 不要照抄原题！请改变题设条件、变量名称、执行顺序或应用场景，命制 5 道紧扣同一核心易错点的全新变式单选题。\n"
        "3. 保留 `*p`、`&a`、`->` 等关键符号；每个题干清晰无歧义。\n"
        "4. 严格输出长度为 5 的 JSON 数组，每道题必须包含字段：\n"
        '   - "question": string\n'
        '   - "options": string[4]（"A. ..." ~ "D. ..."）\n'
        '   - "correct_answer": string（"A" / "B" / "C" / "D"）\n'
        '   - "explanation": string（点明变式陷阱与正确思路）\n'
        '   - "knowledge_point": string（对应易错考点）\n'
        '   - "difficulty": string（固定为 "变式巩固"）\n'
        "5. 直接返回纯 JSON 数组，不要添加代码块围栏或前后闲聊。\n\n"
        "用户历史错题清单：\n"
        f"{mistake_summary}"
    )


def generate_exam_for_course(
    db: Session,
    *,
    exam_type: str,
    task_ids: list[int],
    subject_hint: str = "",
) -> Exam:
    """根据考试类型和选定课程笔记调用大模型组卷并存入 Exam 表。"""
    profile = resolve_exam_type_profile(exam_type)
    combined_notes, resolved_subject, valid_ids = collect_course_notes(
        db, task_ids, subject_hint
    )

    prompt = _build_course_exam_prompt(profile, resolved_subject, combined_notes)
    system_prompt = (
        "你是一位严谨的高校命题专家与教研员，擅长根据不同考试规格命制梯度合理的标准试题。"
        "你必须只输出纯正、可解析的 JSON 数组。"
    )

    logger.info(
        "[EXAM] 开始组卷：exam_type=%s, subject=%s, task_ids=%s, notes_chars=%s",
        profile.key,
        resolved_subject,
        valid_ids,
        len(combined_notes),
    )
    raw_response = llm_complete(
        prompt=prompt,
        system_prompt=system_prompt,
        temperature=0.4,
        max_tokens=4096,
        timeout=settings.LLM_TIMEOUT,
        expect_json=True,
        json_root="array",
        scene="generate_exam",
    )

    questions = _normalize_exam_questions(
        raw_response,
        min_count=profile.min_count,
        max_count=profile.max_count,
        default_topic=resolved_subject,
        default_difficulty=profile.difficulty_label,
    )

    exam_title = f"{resolved_subject} · {profile.key}（{len(questions)} 题）"
    exam = Exam(
        title=exam_title,
        exam_type=profile.key,
        subject=resolved_subject,
        task_ids=json.dumps(valid_ids, ensure_ascii=False),
        questions_json=json.dumps(questions, ensure_ascii=False),
        status="ready",
        total_count=len(questions),
    )
    db.add(exam)
    db.commit()
    db.refresh(exam)
    logger.info("[EXAM] 组卷完成并落库：exam_id=%s, count=%s", exam.id, len(questions))
    return exam


def generate_mistake_practice_exam(
    db: Session,
    *,
    subject: str | None = None,
    mistake_ids: list[int] | None = None,
    limit: int = 20,
) -> Exam:
    """提取历史错题，生成 5 道针对性变式题并存入 Exam 表。"""
    backfill_legacy_mistakes(db)

    query = select(MistakeRecord).order_by(MistakeRecord.id.desc())
    if subject and subject.strip() and subject.strip() != "全部科目":
        query = query.where(MistakeRecord.subject == subject.strip())
    if mistake_ids:
        query = query.where(MistakeRecord.id.in_(mistake_ids))

    records = db.scalars(query.limit(max(5, min(40, limit)))).all()
    if not records:
        raise ValueError("当前错题本为空，先完成随堂小测或模拟考试积累错题后再来巩固吧")

    seen_questions: set[str] = set()
    deduped_records: list[MistakeRecord] = []
    for rec in records:
        key = rec.question.strip()
        if key and key not in seen_questions:
            seen_questions.add(key)
            deduped_records.append(rec)

    subjects = [r.subject for r in deduped_records if r.subject and r.subject != "通用课程"]
    resolved_subject = (
        subject.strip()
        if subject and subject.strip() and subject.strip() != "全部科目"
        else (subjects[0] if len(set(subjects)) == 1 else "错题综合" if subjects else "通用课程")
    )
    related_task_ids = sorted(
        {r.task_id for r in deduped_records if r.task_id is not None}
    )

    prompt = _build_mistake_practice_prompt(deduped_records[:15])
    system_prompt = (
        "你是一位擅长针对学生薄弱点设计变式训练题的 1v1 金牌私教。"
        "你必须只输出纯正、可解析的 5 题 JSON 数组。"
    )

    logger.info(
        "[EXAM] 开始错题变式组卷：mistakes=%s, subject=%s",
        len(deduped_records),
        resolved_subject,
    )
    raw_response = llm_complete(
        prompt=prompt,
        system_prompt=system_prompt,
        temperature=0.45,
        max_tokens=4096,
        timeout=settings.LLM_TIMEOUT,
        expect_json=True,
        json_root="array",
        scene="practice_mistakes",
    )

    questions = _normalize_exam_questions(
        raw_response,
        min_count=5,
        max_count=5,
        default_topic="高频错题变式",
        default_difficulty="变式巩固",
    )

    exam = Exam(
        title=f"{resolved_subject} · 错题变式巩固（5 题）",
        exam_type="错题变式巩固",
        subject=resolved_subject,
        task_ids=json.dumps(related_task_ids, ensure_ascii=False),
        questions_json=json.dumps(questions, ensure_ascii=False),
        status="ready",
        total_count=len(questions),
    )
    db.add(exam)
    db.commit()
    db.refresh(exam)
    logger.info("[EXAM] 错题变式卷落库完成：exam_id=%s", exam.id)
    return exam


def grade_and_submit_exam(
    db: Session,
    exam: Exam,
    answers: dict[str, str],
) -> dict[str, object]:
    """批改模拟试卷并将答错题目自动记录到 MistakeRecord 表。"""
    questions = _parse_json_list(exam.questions_json)
    if not questions:
        raise ValueError("试卷题目为空，无法批改")

    normalized_answers: dict[str, str] = {}
    for raw_k, raw_v in answers.items():
        clean_k = str(raw_k).strip()
        clean_v = str(raw_v or "").strip().upper()[:1]
        if clean_k and clean_v in OPTION_LETTERS:
            normalized_answers[clean_k] = clean_v

    task_ids = _parse_int_list(exam.task_ids)
    primary_task_id = task_ids[0] if task_ids else None
    mistake_source = (
        "mistake_practice" if exam.exam_type == "错题变式巩固" else "exam"
    )

    correct_count = 0
    total_count = len(questions)
    details: list[dict[str, object]] = []
    created_mistakes: list[dict[str, object]] = []

    for idx, q in enumerate(questions, start=1):
        qid = str(q.get("id") or idx)
        user_ans = normalized_answers.get(qid, "")
        correct_ans = str(q.get("correct_answer") or "A").strip().upper()[:1]
        is_correct = user_ans == correct_ans
        if is_correct:
            correct_count += 1

        q_text = str(q.get("question") or "").strip()
        q_options = [str(opt) for opt in (q.get("options") or [])]
        explanation = str(q.get("explanation") or "").strip()
        knowledge_point = str(q.get("knowledge_point") or "").strip()

        details.append(
            {
                "question_id": q.get("id") or idx,
                "user_answer": user_ans,
                "correct_answer": correct_ans,
                "is_correct": is_correct,
                "explanation": explanation,
                "knowledge_point": knowledge_point,
            }
        )

        if not is_correct and q_text:
            analysis_pieces: list[str] = []
            if knowledge_point:
                analysis_pieces.append(f"考点：{knowledge_point}")
            analysis_pieces.append(
                f"在「{exam.exam_type}」错选 {user_ans or '未作答'}，正确答案 {correct_ans}"
            )
            if explanation:
                analysis_pieces.append(f"解析：{explanation}")

            record = MistakeRecord(
                task_id=primary_task_id,
                subject=exam.subject or "通用课程",
                question=q_text,
                options_json=json.dumps(q_options, ensure_ascii=False),
                user_answer=user_ans or "未作答",
                correct_answer=correct_ans,
                error_analysis="；".join(analysis_pieces),
                source=mistake_source,
            )
            db.add(record)
            db.flush()
            created_mistakes.append(serialize_mistake(record))

    score = round(correct_count * 100 / total_count) if total_count > 0 else 0
    exam.user_answers_json = json.dumps(normalized_answers, ensure_ascii=False)
    exam.score = score
    exam.correct_count = correct_count
    exam.total_count = total_count
    exam.status = "submitted"
    exam.submitted_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(exam)

    return {
        "exam": serialize_exam(exam, include_questions=True),
        "details": details,
        "new_mistakes_count": len(created_mistakes),
        "new_mistakes": created_mistakes,
    }


def serialize_mistake(record: MistakeRecord) -> dict[str, object]:
    return {
        "id": record.id,
        "task_id": record.task_id,
        "subject": record.subject,
        "question": record.question,
        "options": _parse_str_list(record.options_json),
        "user_answer": record.user_answer,
        "correct_answer": record.correct_answer,
        "error_analysis": record.error_analysis,
        "source": record.source,
        "created_at": format_utc_iso(record.created_at),
    }


def serialize_exam(
    exam: Exam,
    *,
    include_questions: bool = True,
) -> dict[str, object]:
    user_answers: dict[str, str] = {}
    if exam.user_answers_json:
        try:
            raw_answers = json.loads(exam.user_answers_json)
            if isinstance(raw_answers, dict):
                user_answers = {
                    str(k): str(v) for k, v in raw_answers.items()
                }
        except (json.JSONDecodeError, TypeError):
            user_answers = {}

    payload: dict[str, object] = {
        "id": exam.id,
        "title": exam.title,
        "exam_type": exam.exam_type,
        "subject": exam.subject,
        "task_ids": _parse_int_list(exam.task_ids),
        "status": exam.status,
        "score": exam.score,
        "correct_count": exam.correct_count,
        "total_count": exam.total_count,
        "user_answers": user_answers,
        "created_at": format_utc_iso(exam.created_at),
        "submitted_at": (
            format_utc_iso(exam.submitted_at) if exam.submitted_at else None
        ),
    }
    if include_questions:
        payload["questions"] = _parse_json_list(exam.questions_json)
    return payload
