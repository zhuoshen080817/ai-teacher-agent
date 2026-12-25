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
from app.services.weight_engine import (
    build_weight_rules_prompt_section,
    calculate_question_weight,
    fetch_top_weighted_records,
    format_weighted_records_for_prompt,
    infer_question_attributes,
    normalize_knowledge_points,
    record_question_attempt,
    resolve_priority_tier,
)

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
            "这是【考研模拟】，题目难度要深！请生成 8 道高难拔高压轴级单选题，"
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
    """幂等将历史 Task.wrong_questions 中的随堂错题回填到 MistakeRecord 表（列投影跳过大文本列）。"""
    task_rows = db.execute(
        select(Task.id, Task.subject, Task.wrong_questions)
        .where(Task.wrong_questions.is_not(None))
        .order_by(Task.id.desc())
        .limit(100)
    ).all()
    if not task_rows:
        return 0

    existing_keys = {
        (row[0], row[1])
        for row in db.execute(
            select(MistakeRecord.task_id, MistakeRecord.question)
        ).all()
    }

    inserted = 0
    for task_row in task_rows:
        for item in _parse_json_list(task_row.wrong_questions):
            question = str(item.get("question") or "").strip()
            if not question:
                continue
            key = (task_row.id, question)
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
            subject = str(item.get("subject") or task_row.subject or "通用课程").strip()

            parts: list[str] = []
            if topic:
                parts.append(f"考点：{topic}")
            if chosen or correct:
                parts.append(
                    f"随堂错选 {chosen or '未作答'}，正确答案 {correct or '待核实'}"
                )
            analysis = "；".join(parts) or "历史随堂测验错题，建议巩固相关知识点"
            is_hard, is_error_prone, kps, diff = infer_question_attributes(
                question=question,
                error_analysis=analysis,
                knowledge_point=topic,
            )
            init_weight = calculate_question_weight(
                is_hard=is_hard,
                is_error_prone=is_error_prone,
                wrong_count=1,
                correct_count=0,
                knowledge_points_count=len(kps),
            )

            db.add(
                MistakeRecord(
                    task_id=task_row.id,
                    subject=subject or "通用课程",
                    question=question,
                    options_json=json.dumps(options, ensure_ascii=False),
                    user_answer=chosen,
                    correct_answer=correct,
                    error_analysis=analysis,
                    source="quiz",
                    weight=init_weight,
                    wrong_count=1,
                    correct_count=0,
                    difficulty=diff,
                    is_hard=is_hard,
                    is_error_prone=is_error_prone,
                    knowledge_points_json=json.dumps(kps, ensure_ascii=False),
                    last_is_correct=False,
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

    real_ids = [tid for tid in unique_ids if tid != 0]
    tasks_by_id = (
        {
            row.id: row
            for row in db.execute(
                select(
                    Task.id,
                    Task.subject,
                    Task.filename,
                    Task.result,
                    Task.ppt_context,
                    Task.image_context,
                ).where(Task.id.in_(real_ids))
            ).all()
        }
        if real_ids
        else {}
    )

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

        task_row = tasks_by_id.get(tid)
        if task_row is None:
            continue
        notes_text = (task_row.result or "").strip()
        ppt_extra = (task_row.ppt_context or "").strip()
        img_extra = (task_row.image_context or "").strip()
        if not notes_text and not ppt_extra and not img_extra:
            continue
        task_subj = (task_row.subject or "通用课程").strip()
        parts: list[str] = []
        if notes_text:
            parts.append(notes_text)
        if ppt_extra:
            parts.append(f"【补充课件资料】\n{ppt_extra[:4000]}")
        if img_extra:
            parts.append(f"【补充板书图片】\n{img_extra[:3000]}")
        note_sections.append(
            f"【课程 #{task_row.id} · {task_subj} · {task_row.filename}】\n"
            + "\n\n".join(parts)
        )
        if task_subj and task_subj != "通用课程":
            subjects.append(task_subj)
        valid_ids.append(task_row.id)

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
        raw_difficulty = str(item.get("difficulty") or default_difficulty).strip()[:20]
        raw_kps = item.get("knowledge_points")
        explicit_kps = (
            [str(kp).strip() for kp in raw_kps if str(kp).strip()]
            if isinstance(raw_kps, list)
            else normalize_knowledge_points(
                str(raw_kps) if isinstance(raw_kps, str) else None,
                knowledge_point,
            )
        )
        explicit_hard = (
            item.get("is_hard") if isinstance(item.get("is_hard"), bool) else None
        )
        explicit_prone = (
            item.get("is_error_prone")
            if isinstance(item.get("is_error_prone"), bool)
            else None
        )
        is_hard, is_error_prone, kps, difficulty = infer_question_attributes(
            question=question,
            difficulty=raw_difficulty or default_difficulty,
            explanation=explanation,
            knowledge_point=knowledge_point,
            knowledge_points=explicit_kps,
            is_hard=explicit_hard,
            is_error_prone=explicit_prone,
        )
        raw_src_id = item.get("source_record_id")
        source_record_id: int | None = None
        if isinstance(raw_src_id, int) and raw_src_id > 0:
            source_record_id = raw_src_id
        elif isinstance(raw_src_id, str) and raw_src_id.strip().isdigit():
            parsed_id = int(raw_src_id.strip())
            if parsed_id > 0:
                source_record_id = parsed_id

        priority_tag = str(item.get("priority_tag") or "").strip()[:32]
        if not priority_tag:
            priority_tag = (
                "高危重点"
                if (is_hard and is_error_prone)
                else "难题"
                if is_hard
                else "易错题"
                if is_error_prone
                else "多知识点"
                if len(kps) >= 2
                else "常规"
            )

        normalized.append(
            {
                "id": len(normalized) + 1,
                "question": question,
                "options": options,
                "correct_answer": correct_answer,
                "explanation": explanation,
                "knowledge_point": knowledge_point,
                "knowledge_points": kps,
                "difficulty": difficulty,
                "is_hard": is_hard,
                "is_error_prone": is_error_prone,
                "priority_tag": priority_tag,
                "source_record_id": source_record_id,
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
    *,
    weighted_records: list[MistakeRecord] | None = None,
) -> str:
    weight_rules = build_weight_rules_prompt_section(mode="exam")
    weighted_section = ""
    if weighted_records:
        weighted_text = format_weighted_records_for_prompt(
            weighted_records, max_items=12
        )
        weighted_section = (
            "\n\n用户当前历史高权重题池（已按 weight 降序排列，包含做对的难题、易错题、高频错题与多知识点综合题）：\n"
            f"{weighted_text}\n"
            "请严厉执行：优先围绕上述权重最高的题目与考点设计进阶题或变式题，绝不能因为难题已做对就忽略巩固！"
        )

    return (
        f"请作为资深命题教师，围绕课程【{subject}】的全部笔记生成一份{profile.key}试卷。\n"
        f"命题要求：{profile.instruction}\n"
        "出题原则：请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。\n\n"
        f"{weight_rules}\n\n"
        "严格输出规范：\n"
        f"1. 请输出严格的 JSON 数组，必须包含 {profile.target_count} 道高质量单项选择题"
        f"（不少于 {profile.min_count} 道、不超过 {profile.max_count} 道）。\n"
        "2. 每道题必须包含以下字段：\n"
        '   - "question": string，题干清晰准确，保留 `*p`、`&a`、`->` 等代码或公式符号。\n'
        '   - "options": string[4]，严格 4 个选项，格式为 "A. ..."、"B. ..."、"C. ..."、"D. ..."。\n'
        '   - "correct_answer": string，仅填 "A" / "B" / "C" / "D" 之一。\n'
        '   - "explanation": string，1~3 句解析，说明正确选项依据与干扰项错因。\n'
        '   - "knowledge_point": string，对应的核心考点名称。\n'
        '   - "knowledge_points": string[]，本题涉及的所有知识点数组（多知识点综合题请列出 2 个及以上）。\n'
        f'   - "difficulty": string，标明难度级别（如 "{profile.difficulty_label}" / "难题" / "易错" / "多知识点综合"）。\n'
        '   - "is_hard": boolean，是否为高阶难题。\n'
        '   - "is_error_prone": boolean，是否为高频易错/陷阱题。\n'
        '   - "priority_tag": string，优先级标签（如 "极端高危" / "难题巩固" / "易错辨析" / "多知识点综合" / "常规基础"）。\n'
        "3. 直接返回合法 JSON 数组，不要输出任何额外解释或 Markdown 围栏。\n\n"
        "课程笔记内容如下：\n"
        f"{notes}"
        f"{weighted_section}"
    )


def _build_mistake_practice_prompt(records: list[MistakeRecord]) -> str:
    weight_rules = build_weight_rules_prompt_section(mode="practice")
    weighted_summary = format_weighted_records_for_prompt(records, max_items=15)
    return (
        "请基于多维权重自适应引擎，从下方按 weight 降序排列的候选题目池中，严格挑选高权重题目并命制 5 道针对性变式题。\n\n"
        f"{weight_rules}\n\n"
        "命题要求：\n"
        "0. 出题原则：请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。\n"
        "1. 严格按权重降序优先覆盖排在前面的高权重记录（例如：难题或易错题做错 > 难题做对 / 累计错2次 > 易错题 > 普通错题 > 多知识点综合题 > 普通题）。\n"
        "2. 不要照抄原题！请改变题设条件、变量名称、执行顺序或应用场景，命制 5 道紧扣同一核心考点或高阶思维的全新变式单选题。\n"
        "3. 对于【难题做对】的记录，请出更高一层的进阶变式来巩固高阶思维；对于【易错题】或【高危错题】，请强化反例与陷阱辨析。\n"
        "4. 保留 `*p`、`&a`、`->` 等关键符号；每个题干清晰无歧义。\n"
        "5. 严格输出长度为 5 的 JSON 数组，每道题必须包含字段：\n"
        '   - "question": string\n'
        '   - "options": string[4]（"A. ..." ~ "D. ..."）\n'
        '   - "correct_answer": string（"A" / "B" / "C" / "D"）\n'
        '   - "explanation": string（点明变式陷阱与正确思路）\n'
        '   - "knowledge_point": string（对应核心考点）\n'
        '   - "knowledge_points": string[]（涉及的全部知识点列表）\n'
        '   - "difficulty": string（如 "难题" / "易错" / "多知识点综合" / "变式巩固"）\n'
        '   - "is_hard": boolean\n'
        '   - "is_error_prone": boolean\n'
        '   - "source_record_id": number | null（所对应的原候选记录 record_id）\n'
        "6. 直接返回纯 JSON 数组，不要添加代码块围栏或前后闲聊。\n\n"
        "按权重降序排列的 Top 候选题目池：\n"
        f"{weighted_summary}"
    )


def generate_exam_for_course(
    db: Session,
    *,
    exam_type: str,
    task_ids: list[int],
    subject_hint: str = "",
) -> Exam:
    """根据考试类型和选定课程笔记，结合多维权重题池调用大模型组卷并存入 Exam 表。"""
    profile = resolve_exam_type_profile(exam_type)
    combined_notes, resolved_subject, valid_ids = collect_course_notes(
        db, task_ids, subject_hint
    )

    backfill_legacy_mistakes(db)
    weighted_records = fetch_top_weighted_records(
        db,
        subject=resolved_subject,
        task_ids=valid_ids,
        limit=12,
        only_wrong=False,
    )
    if not weighted_records:
        weighted_records = fetch_top_weighted_records(
            db, limit=8, only_wrong=False
        )

    prompt = _build_course_exam_prompt(
        profile,
        resolved_subject,
        combined_notes,
        weighted_records=weighted_records,
    )
    system_prompt = (
        "你是一位严谨、客观的命题专家，擅长基于给定内容命制梯度合理的标准试题。"
        "请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。"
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
    """按多维权重 weight 降序拉取 Top N 题（不局限于错题），结合 LLM 生成 5 道针对性变式题并存入 Exam 表。"""
    backfill_legacy_mistakes(db)

    deduped_records = fetch_top_weighted_records(
        db,
        subject=subject,
        record_ids=mistake_ids,
        limit=max(5, min(40, limit)),
        only_wrong=False,
    )
    if not deduped_records:
        raise ValueError("当前题库与错题本为空，先完成随堂小测或模拟考试积累作答记录后再来巩固吧")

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
        "请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。"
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
    weight_updates: list[dict[str, object]] = []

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
        q_kps_raw = q.get("knowledge_points")
        q_kps = (
            [str(kp).strip() for kp in q_kps_raw if str(kp).strip()]
            if isinstance(q_kps_raw, list)
            else None
        )
        q_diff = str(q.get("difficulty") or "").strip()
        q_is_hard = (
            q.get("is_hard") if isinstance(q.get("is_hard"), bool) else None
        )
        q_is_error_prone = (
            q.get("is_error_prone")
            if isinstance(q.get("is_error_prone"), bool)
            else None
        )
        raw_src_id = q.get("source_record_id")
        q_source_record_id = (
            raw_src_id if isinstance(raw_src_id, int) and raw_src_id > 0 else None
        )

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

        if q_text:
            analysis_pieces: list[str] = []
            if knowledge_point:
                analysis_pieces.append(f"考点：{knowledge_point}")
            if not is_correct:
                analysis_pieces.append(
                    f"在「{exam.exam_type}」错选 {user_ans or '未作答'}，正确答案 {correct_ans}"
                )
            if explanation:
                analysis_pieces.append(f"解析：{explanation}")

            record = record_question_attempt(
                db,
                question=q_text,
                subject=exam.subject or "通用课程",
                is_correct=is_correct,
                options=q_options,
                user_answer=user_ans if not is_correct else (user_ans or correct_ans),
                correct_answer=correct_ans,
                error_analysis="；".join(analysis_pieces),
                source=mistake_source,
                task_id=primary_task_id,
                difficulty=q_diff,
                is_hard=q_is_hard,
                is_error_prone=q_is_error_prone,
                knowledge_point=knowledge_point,
                knowledge_points=q_kps,
                source_record_id=q_source_record_id,
            )
            record_kps = _parse_str_list(record.knowledge_points_json)
            weight_updates.append(
                {
                    "record_id": record.id,
                    "question_id": q.get("id") or idx,
                    "is_correct": is_correct,
                    "weight": round(float(record.weight or 1.0), 2),
                    "priority_tier": resolve_priority_tier(
                        is_hard=bool(record.is_hard),
                        is_error_prone=bool(record.is_error_prone),
                        wrong_count=int(record.wrong_count or 0),
                        correct_count=int(record.correct_count or 0),
                        knowledge_points_count=len(record_kps),
                    ),
                    "wrong_count": int(record.wrong_count or 0),
                    "correct_count": int(record.correct_count or 0),
                }
            )
            if not is_correct:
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
        "weight_updates": weight_updates,
    }


def serialize_mistake(record: MistakeRecord) -> dict[str, object]:
    knowledge_points = _parse_str_list(record.knowledge_points_json)
    wrong_count = int(record.wrong_count or 0)
    correct_count = int(record.correct_count or 0)
    is_hard = bool(record.is_hard)
    is_error_prone = bool(record.is_error_prone)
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
        "weight": round(float(record.weight or 1.0), 2),
        "wrong_count": wrong_count,
        "correct_count": correct_count,
        "difficulty": record.difficulty or "普通",
        "is_hard": is_hard,
        "is_error_prone": is_error_prone,
        "knowledge_points": knowledge_points,
        "last_is_correct": bool(record.last_is_correct),
        "priority_tier": resolve_priority_tier(
            is_hard=is_hard,
            is_error_prone=is_error_prone,
            wrong_count=wrong_count,
            correct_count=correct_count,
            knowledge_points_count=len(knowledge_points),
        ),
        "created_at": format_utc_iso(record.created_at),
        "updated_at": format_utc_iso(record.updated_at),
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
