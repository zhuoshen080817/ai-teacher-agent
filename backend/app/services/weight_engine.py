"""多维权重自适应出题与推荐引擎。

实现 5 条核心权重铁律，抛弃传统“仅错题优先”的单一逻辑：
1. 【难题做对】权重 (6.0) > 【易错题】权重 (4.5) > 【普通错题】权重 (3.0)
2. 【易错题】权重 (4.5) > 【普通错题】权重 (3.0)
3. 【错题累加机制】：普通题累计做错 2 次，权重自动提升至与【难题做对】相等 (6.0)
4. 【极端高危题】：【难题】或【易错题】做错，权重最高 (>= 10.0)，处于第一优先级
5. 【多知识点题】：包含多个知识点的综合题 (2.0)，排在特定高优类型之后，高于普通题 (1.0)
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.exam import MistakeRecord

WEIGHT_NORMAL = 1.0
WEIGHT_MULTI_KP = 2.0
WEIGHT_NORMAL_WRONG = 3.0
WEIGHT_ERROR_PRONE = 4.5
WEIGHT_HARD_UNANSWERED = 5.0
WEIGHT_HARD_CORRECT = 6.0
WEIGHT_WRONG_TWICE = 6.0
WEIGHT_HIGH_RISK_BASE = 10.0
WEIGHT_HIGH_RISK_BOTH_BASE = 11.0
WEIGHT_EXTRA_WRONG_STEP = 0.5
WEIGHT_NORMAL_WRONG_CAP = 9.5

_HARD_KEYWORDS = (
    "难题",
    "困难",
    "高难",
    "压轴",
    "考研",
    "拔高",
    "hard",
    "竞赛",
    "挑战",
)

_ERROR_PRONE_KEYWORDS = (
    "易错",
    "陷阱",
    "误区",
    "混淆",
    "极易错",
    "高频错",
    "常错",
    "坑",
    "error_prone",
)

_KP_SPLIT_RE = re.compile(r"[、,，;；+/\n]+|\s+(?:与|及|和)\s+")


def normalize_question_key(question: str) -> str:
    """将题干空白折叠为单空格并去除首尾空白，用于稳定去重与匹配。"""
    return re.sub(r"\s+", " ", (question or "")).strip()


def _parse_str_list_safe(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [str(item).strip() for item in data if str(item).strip()]


def normalize_knowledge_points(
    knowledge_points: list[str] | str | None,
    knowledge_point: str = "",
) -> list[str]:
    """标准化并去重保序拆分多知识点列表。"""
    raw_tokens: list[str] = []
    if isinstance(knowledge_points, list):
        for item in knowledge_points:
            text = str(item or "").strip()
            if text:
                raw_tokens.extend(_KP_SPLIT_RE.split(text))
    elif isinstance(knowledge_points, str) and knowledge_points.strip():
        raw_tokens.extend(_KP_SPLIT_RE.split(knowledge_points.strip()))

    if knowledge_point and knowledge_point.strip():
        raw_tokens.extend(_KP_SPLIT_RE.split(knowledge_point.strip()))

    seen: set[str] = set()
    result: list[str] = []
    for token in raw_tokens:
        cleaned = re.sub(r"\s+", " ", token).strip(" ·-—:：")
        if not cleaned or len(cleaned) > 60:
            continue
        lowered = cleaned.lower()
        if lowered in seen:
            continue
        seen.add(lowered)
        result.append(cleaned)
    return result


def infer_question_attributes(
    *,
    question: str = "",
    difficulty: str = "",
    explanation: str = "",
    error_analysis: str = "",
    knowledge_point: str = "",
    knowledge_points: list[str] | None = None,
    is_hard: bool | None = None,
    is_error_prone: bool | None = None,
) -> tuple[bool, bool, list[str], str]:
    """根据显式参数与题目文本/标签推断难题、易错题与多知识点属性。"""
    normalized_kps = normalize_knowledge_points(knowledge_points, knowledge_point)
    diff_clean = (difficulty or "").strip()[:32]
    diff_lower = diff_clean.lower()

    if is_hard is not None:
        resolved_is_hard = bool(is_hard)
    else:
        hard_haystack = " ".join([diff_lower, question.lower(), explanation.lower()])
        resolved_is_hard = any(kw in hard_haystack for kw in _HARD_KEYWORDS)

    if is_error_prone is not None:
        resolved_is_error_prone = bool(is_error_prone)
    else:
        prone_haystack = " ".join(
            [
                diff_lower,
                explanation.lower(),
                error_analysis.lower(),
                knowledge_point.lower(),
            ]
        )
        resolved_is_error_prone = any(
            kw in prone_haystack for kw in _ERROR_PRONE_KEYWORDS
        )

    if not diff_clean:
        if resolved_is_hard:
            diff_clean = "难题"
        elif resolved_is_error_prone:
            diff_clean = "易错"
        elif len(normalized_kps) >= 2:
            diff_clean = "多知识点综合"
        else:
            diff_clean = "普通"

    return resolved_is_hard, resolved_is_error_prone, normalized_kps, diff_clean


def calculate_question_weight(
    *,
    is_hard: bool = False,
    is_error_prone: bool = False,
    wrong_count: int = 0,
    correct_count: int = 0,
    knowledge_points_count: int = 0,
) -> float:
    """严格按 5 条多维权重规则计算题目推荐权重。"""
    wrongs = max(0, int(wrong_count))
    corrects = max(0, int(correct_count))
    kp_count = max(0, int(knowledge_points_count))

    # 规则 4：极端高危题（难题或易错题做错）处于第一优先级 (>= 10.0)
    if (is_hard or is_error_prone) and wrongs >= 1:
        base = (
            WEIGHT_HIGH_RISK_BOTH_BASE
            if (is_hard and is_error_prone)
            else WEIGHT_HIGH_RISK_BASE
        )
        return round(base + WEIGHT_EXTRA_WRONG_STEP * (wrongs - 1), 2)

    # 规则 1：难题做对 (6.0) > 易错题 (4.5) > 普通错题 (3.0)
    if is_hard and corrects >= 1:
        return WEIGHT_HARD_CORRECT

    # 规则 3：普通题累计做错 2 次，权重提升到与【难题做对】相等 (6.0)
    if wrongs >= 2:
        raw = WEIGHT_WRONG_TWICE + WEIGHT_EXTRA_WRONG_STEP * (wrongs - 2)
        return round(min(WEIGHT_NORMAL_WRONG_CAP, raw), 2)

    # 规则 2：易错题 (4.5) > 普通错题 (3.0)
    if is_error_prone:
        return WEIGHT_ERROR_PRONE

    # 普通单次错题 (3.0)
    if wrongs == 1:
        return WEIGHT_NORMAL_WRONG

    # 规则 5：多知识点综合题 (2.0)，排在特定类型之后，高于普通题 (1.0)
    if kp_count >= 2:
        return WEIGHT_MULTI_KP

    # 未作答高阶难题兜底
    if is_hard:
        return WEIGHT_HARD_UNANSWERED

    return WEIGHT_NORMAL


def resolve_priority_tier(
    *,
    is_hard: bool = False,
    is_error_prone: bool = False,
    wrong_count: int = 0,
    correct_count: int = 0,
    knowledge_points_count: int = 0,
) -> str:
    """返回题目对应的中文优先级档位名称。"""
    wrongs = max(0, int(wrong_count))
    corrects = max(0, int(correct_count))
    kp_count = max(0, int(knowledge_points_count))

    if (is_hard or is_error_prone) and wrongs >= 1:
        return "极端高危题"
    if is_hard and corrects >= 1:
        return "难题做对巩固"
    if wrongs >= 2:
        return "累计高频错题"
    if is_error_prone:
        return "易错题"
    if wrongs == 1:
        return "普通错题"
    if kp_count >= 2:
        return "多知识点综合题"
    if is_hard:
        return "高阶难题"
    return "普通题"


def build_weight_rules_prompt_section(*, mode: str = "exam") -> str:
    """生成严厉的多维权重自适应出题与推荐指令片段。"""
    header = (
        "【严厉指令：多维权重自适应组卷引擎（必须严格遵守，严禁回退到只出做错题的旧逻辑）】"
        if mode == "exam"
        else "【严厉指令：多维权重自适应靶向变式规则（严禁只挑普通错题，必须严格按权重优先级选拔与命题）】"
    )
    return (
        f"{header}\n"
        "请严格按照以下权重等级与优先顺序挑选考点、分配题量并设计题目/变式：\n"
        "1. 【第一优先级 · 极端高危题（权重 >= 10.0）】：凡是【难题】或【易错题】做错过的记录，处于最高第一优先级，必须最先覆盖并设计深度反陷阱变式。\n"
        "2. 【第二优先级 · 难题做对（权重 6.0）与累计错 2 次以上题（权重 >= 6.0）】：\n"
        "   - 即使某道【难题】用户已经做对（权重 6.0），其优先级仍高于【易错题】（4.5）和【普通错题】（3.0），必须高频率出题巩固高阶思维！\n"
        "   - 某道普通题若累计做错达到 2 次，其权重等同于【难题做对】（6.0），须给予同等高频率变式训练。\n"
        "3. 【第三优先级 · 易错题（权重 4.5）】：【易错题】优先级严格高于【普通错题】（3.0），须重点设置易混概念辨析干扰项。\n"
        "4. 【第四优先级 · 普通错题（权重 3.0）】：常规单次做错题，权重高于多知识点题与普通题。\n"
        "5. 【第五优先级 · 多知识点综合题（权重 2.0）】：包含 2 个及以上知识点的综合题，排在以上特定类型之后，但必须高于单知识点普通基础题（1.0）。\n"
        "6. 【第六优先级 · 普通基础题（权重 1.0）】：仅在名额有余时作为基础铺垫少量补充。"
    )


def format_weighted_records_for_prompt(
    records: list[MistakeRecord],
    max_items: int = 15,
) -> str:
    """将按权重降序排列的题池记录格式化为大模型可读上下文。"""
    lines: list[str] = []
    for idx, record in enumerate(records[:max_items], start=1):
        kps = _parse_str_list_safe(record.knowledge_points_json)
        tier = resolve_priority_tier(
            is_hard=bool(record.is_hard),
            is_error_prone=bool(record.is_error_prone),
            wrong_count=int(record.wrong_count or 0),
            correct_count=int(record.correct_count or 0),
            knowledge_points_count=len(kps),
        )
        tags: list[str] = []
        if record.is_hard:
            tags.append("难题")
        if record.is_error_prone:
            tags.append("易错题")
        if len(kps) >= 2:
            tags.append(f"多知识点({','.join(kps[:4])})")
        elif kps:
            tags.append(f"知识点:{kps[0]}")
        tag_str = " / ".join(tags) if tags else "常规题"

        status_text = (
            "最近作答正确（用于高阶巩固）"
            if record.last_is_correct and int(record.wrong_count or 0) == 0
            else f"用户作答：{record.user_answer or '未作答'} | 正确答案：{record.correct_answer or '待核实'}"
        )
        lines.append(
            f"{idx}. [record_id={record.id} | 权重={float(record.weight or 1.0):.2f} | "
            f"优先级={tier} | 错{int(record.wrong_count or 0)}次/对{int(record.correct_count or 0)}次 | "
            f"标签={tag_str}] 【{record.subject}】原题：{record.question}\n"
            f"   {status_text}\n"
            f"   诊断与解析：{record.error_analysis or '强化核心原理与高阶迁移'}"
        )
    return "\n".join(lines)


def fetch_top_weighted_records(
    db: Session,
    *,
    subject: str | None = None,
    record_ids: list[int] | None = None,
    task_ids: list[int] | None = None,
    limit: int = 20,
    only_wrong: bool = False,
) -> list[MistakeRecord]:
    """按多维权重降序从数据库拉取 Top N 题目（默认涵盖做对的难题等全题池）。"""
    safe_limit = max(1, min(100, int(limit)))
    query = select(MistakeRecord).order_by(
        MistakeRecord.weight.desc(),
        MistakeRecord.wrong_count.desc(),
        MistakeRecord.updated_at.desc(),
        MistakeRecord.id.desc(),
    )

    clean_subject = (subject or "").strip()
    has_specific_subject = bool(
        clean_subject
        and clean_subject not in ("全部科目", "通用课程", "综合复习", "错题综合")
    )

    if task_ids and has_specific_subject:
        query = query.where(
            or_(
                MistakeRecord.task_id.in_(task_ids),
                MistakeRecord.subject == clean_subject,
            )
        )
    elif task_ids:
        query = query.where(MistakeRecord.task_id.in_(task_ids))
    elif has_specific_subject:
        query = query.where(MistakeRecord.subject == clean_subject)

    if record_ids:
        query = query.where(MistakeRecord.id.in_(record_ids))

    if only_wrong:
        query = query.where(MistakeRecord.wrong_count > 0)

    # 多取一批用于题干规范化去重后再截取 Top N
    raw_records = db.scalars(query.limit(safe_limit * 3)).all()
    seen_questions: set[str] = set()
    deduped: list[MistakeRecord] = []
    for rec in raw_records:
        key = normalize_question_key(rec.question)
        if not key or key in seen_questions:
            continue
        seen_questions.add(key)
        deduped.append(rec)
        if len(deduped) >= safe_limit:
            break
    return deduped


def _merge_knowledge_points(
    existing_json: str | None,
    new_kps: list[str],
) -> list[str]:
    merged = _parse_str_list_safe(existing_json)
    seen = {item.lower() for item in merged}
    for kp in new_kps:
        if kp.lower() not in seen:
            seen.add(kp.lower())
            merged.append(kp)
    return merged


def _apply_attempt_to_record(
    record: MistakeRecord,
    *,
    is_correct: bool,
    now: datetime,
) -> None:
    if is_correct:
        record.correct_count = int(record.correct_count or 0) + 1
        record.last_is_correct = True
    else:
        record.wrong_count = int(record.wrong_count or 0) + 1
        record.last_is_correct = False

    kps = _parse_str_list_safe(record.knowledge_points_json)
    record.weight = calculate_question_weight(
        is_hard=bool(record.is_hard),
        is_error_prone=bool(record.is_error_prone),
        wrong_count=int(record.wrong_count or 0),
        correct_count=int(record.correct_count or 0),
        knowledge_points_count=len(kps),
    )
    record.updated_at = now


def record_question_attempt(
    db: Session,
    *,
    question: str,
    subject: str,
    is_correct: bool,
    options: list[str] | None = None,
    user_answer: str = "",
    correct_answer: str = "",
    error_analysis: str = "",
    source: str = "exam",
    task_id: int | None = None,
    difficulty: str = "",
    is_hard: bool | None = None,
    is_error_prone: bool | None = None,
    knowledge_point: str = "",
    knowledge_points: list[str] | None = None,
    source_record_id: int | None = None,
) -> MistakeRecord:
    """记录单次答题结果并实时更新对应题目的多维权重与错/对次数。"""
    clean_question = normalize_question_key(question)
    if not clean_question:
        raise ValueError("题目内容不能为空")

    clean_subject = (subject or "").strip() or "通用课程"
    clean_options = [str(opt).strip() for opt in (options or []) if str(opt).strip()][:4]
    clean_user_ans = (user_answer or "").strip()
    clean_correct_ans = (correct_answer or "").strip()
    clean_analysis = (error_analysis or "").strip()

    resolved_hard, resolved_prone, resolved_kps, resolved_diff = (
        infer_question_attributes(
            question=clean_question,
            difficulty=difficulty,
            explanation=clean_analysis,
            error_analysis=clean_analysis,
            knowledge_point=knowledge_point,
            knowledge_points=knowledge_points,
            is_hard=is_hard,
            is_error_prone=is_error_prone,
        )
    )

    existing = db.scalar(
        select(MistakeRecord)
        .where(
            MistakeRecord.subject == clean_subject,
            MistakeRecord.question == clean_question,
        )
        .order_by(MistakeRecord.id.desc())
        .limit(1)
    )

    if existing is None:
        candidates = db.scalars(
            select(MistakeRecord)
            .where(MistakeRecord.subject == clean_subject)
            .order_by(MistakeRecord.id.desc())
            .limit(200)
        ).all()
        for candidate in candidates:
            if normalize_question_key(candidate.question) == clean_question:
                existing = candidate
                break

    now = datetime.now(timezone.utc)
    if existing is not None:
        merged_kps = _merge_knowledge_points(
            existing.knowledge_points_json, resolved_kps
        )
        existing.is_hard = bool(existing.is_hard) or resolved_hard
        existing.is_error_prone = bool(existing.is_error_prone) or resolved_prone
        existing.knowledge_points_json = json.dumps(merged_kps, ensure_ascii=False)
        if resolved_diff and (not existing.difficulty or existing.difficulty == "普通"):
            existing.difficulty = resolved_diff
        if clean_options and not _parse_str_list_safe(existing.options_json):
            existing.options_json = json.dumps(clean_options, ensure_ascii=False)
        if clean_correct_ans:
            existing.correct_answer = clean_correct_ans
        if not is_correct:
            existing.user_answer = clean_user_ans or "未作答"
            if clean_analysis:
                existing.error_analysis = clean_analysis
        elif clean_analysis and not existing.error_analysis:
            existing.error_analysis = clean_analysis
        if task_id is not None and existing.task_id is None:
            existing.task_id = task_id

        _apply_attempt_to_record(existing, is_correct=is_correct, now=now)
        target_record = existing
    else:
        wrong_init = 0 if is_correct else 1
        correct_init = 1 if is_correct else 0
        init_weight = calculate_question_weight(
            is_hard=resolved_hard,
            is_error_prone=resolved_prone,
            wrong_count=wrong_init,
            correct_count=correct_init,
            knowledge_points_count=len(resolved_kps),
        )
        target_record = MistakeRecord(
            task_id=task_id,
            subject=clean_subject,
            question=clean_question,
            options_json=json.dumps(clean_options, ensure_ascii=False),
            user_answer=clean_user_ans if not is_correct else (clean_user_ans or clean_correct_ans),
            correct_answer=clean_correct_ans,
            error_analysis=clean_analysis,
            source=(source or "exam").strip()[:32] or "exam",
            weight=init_weight,
            wrong_count=wrong_init,
            correct_count=correct_init,
            difficulty=resolved_diff,
            is_hard=resolved_hard,
            is_error_prone=resolved_prone,
            knowledge_points_json=json.dumps(resolved_kps, ensure_ascii=False),
            last_is_correct=is_correct,
            updated_at=now,
        )
        db.add(target_record)

    db.flush()

    if source_record_id is not None and source_record_id != target_record.id:
        parent = db.get(MistakeRecord, source_record_id)
        if parent is not None:
            _apply_attempt_to_record(parent, is_correct=is_correct, now=now)
            db.flush()

    return target_record
