"""错因异步标签化（Tagging）、自研聚类分析算法与靶向急救包生成服务。"""

from __future__ import annotations

import json
import logging
import re
from collections import Counter

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models.exam import MistakeRecord, RescuePack
from app.services.exam_service import backfill_legacy_mistakes, format_utc_iso
from app.services.llm_service import llm_complete

logger = logging.getLogger(__name__)

TAG_HEADER_RE = re.compile(r"^【标签：([^】]+)】\s*")
_TOPIC_RE = re.compile(r"考点[:：]\s*([^；;\n，,。]+)")
_STRIP_NOISE_RE = re.compile(r"[\s`\"'“”‘’()（）\[\]【】·.,，。:：;；!！?？/\\-]+")

_FALLBACK_KEYWORD_RULES: list[tuple[tuple[str, ...], str]] = [
    (("指针", "解引用", "*p", "星号", "取地址", "野指针", "悬空指针", "步长"), "指针解引用混淆"),
    (("内存泄漏", "malloc", "free", "未释放", "new", "delete", "泄漏"), "内存管理与泄漏"),
    (("边界", "越界", "空指针", "null", "下标", "溢出", "除零", "终止条件"), "边界条件未考虑"),
    (("数组", "sizeof", "退化", "首元素", "a[", "arr["), "数组与指针辨析"),
    (("函数指针", "回调", "(*fp)"), "函数指针语法混淆"),
    (("语法", "分号", "声明", "定义", "初始化", "优先级", "类型不匹配", "写法", "int "), "基本语法错误"),
    (("递归", "循环", "复杂度", "栈"), "递归与逻辑推导混淆"),
]


def extract_explicit_tags(error_analysis: str | None) -> list[str]:
    """从 error_analysis 前缀解析【标签：A｜B】中的显式标签。"""
    text = (error_analysis or "").strip()
    match = TAG_HEADER_RE.match(text)
    if not match:
        return []
    raw_part = match.group(1)
    tokens = re.split(r"[｜|,，、/]+", raw_part)
    tags: list[str] = []
    for token in tokens:
        cleaned = token.strip()[:24]
        if cleaned and cleaned not in tags:
            tags.append(cleaned)
        if len(tags) >= 2:
            break
    return tags


def strip_tag_header(error_analysis: str | None) -> str:
    """去掉【标签：...】前缀，返回纯错因诊断正文。"""
    text = (error_analysis or "").strip()
    return TAG_HEADER_RE.sub("", text, count=1).strip()


def format_tagged_error_analysis(tags: list[str], detail: str) -> str:
    """将 1-2 个规范错因标签与诊断正文拼装写回 error_analysis。"""
    cleaned_tags: list[str] = []
    for tag in tags:
        clean_tag = re.sub(r"[【】｜|]", "", str(tag or "")).strip()[:20]
        if clean_tag and clean_tag not in cleaned_tags:
            cleaned_tags.append(clean_tag)
        if len(cleaned_tags) >= 2:
            break

    body = strip_tag_header(detail)
    if not cleaned_tags:
        return body
    tag_prefix = f"【标签：{'｜'.join(cleaned_tags)}】"
    return f"{tag_prefix} {body}".strip()


def infer_fallback_tags(
    question: str,
    error_analysis: str,
    subject: str = "",
) -> list[str]:
    """0 费用启发式标签推导：用于历史错题或大模型异常兜底。"""
    combined = f"{question} {error_analysis}".lower()
    matched: list[str] = []

    for keywords, label in _FALLBACK_KEYWORD_RULES:
        if any(kw.lower() in combined for kw in keywords):
            if label not in matched:
                matched.append(label)
            if len(matched) >= 2:
                return matched

    topic_match = _TOPIC_RE.search(error_analysis or "")
    if topic_match:
        topic = topic_match.group(1).strip()[:16]
        has_code_syntax = any(ch in topic for ch in ("(", ")", "[", "]", ";", "=", "*"))
        if (
            topic
            and not has_code_syntax
            and topic not in ("综合应用", "通用课程")
            and topic not in matched
        ):
            matched.append(f"{topic}混淆" if len(topic) <= 8 else topic)

    if not matched:
        clean_subj = (subject or "").strip()
        if clean_subj and clean_subj not in ("通用课程", "综合复习"):
            matched.append(f"{clean_subj[:8]}概念混淆")
        else:
            matched.append("核心概念混淆")

    return matched[:2]


def _extract_json_object_payload(raw_text: str) -> dict[str, object]:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```\s*$", "", cleaned)

    candidates = [cleaned]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        candidates.append(cleaned[start : end + 1])

    for text_candidate in candidates:
        try:
            parsed = json.loads(text_candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue
    raise ValueError("错因打标返回非 JSON 对象")


def _build_tagging_prompt(
    *,
    subject: str,
    question: str,
    options: list[str],
    user_answer: str,
    correct_answer: str,
    current_analysis: str,
) -> str:
    options_text = "\n".join(options) if options else "（无选项快照）"
    return (
        "请作为一位拥有20年教龄的特级教师，诊断学生下面这道错题的根本错因，并打上 1～2 个精准错因标签。\n\n"
        f"科目：{subject}\n"
        f"题目：{question}\n"
        f"选项：\n{options_text}\n"
        f"学生错选：{user_answer or '未作答'} | 正确答案：{correct_answer or '待核实'}\n"
        f"已有解析参考：{current_analysis or '无'}\n\n"
        "请严格返回如下 JSON 对象（不要输出 Markdown 围栏或额外文字）：\n"
        '{"tags": ["标签1", "标签2"], "diagnosis": "一句话精准指出学生为什么会选错及避坑关键"}\n\n'
        "标签规范：\n"
        "1. 数量为 1～2 个，每个标签 4～12 字，优先复用标准错因命名（如“指针解引用混淆”、“边界条件未考虑”、“基本语法错误”、“内存管理与泄漏”、“概念理解偏差”）。\n"
        "2. 禁止出现“做错了”“不仔细”等空泛词。"
    )


def tag_mistake_records_task(mistake_ids: list[int]) -> None:
    """后台异步任务：为新增错题打上 1-2 个错因标签并写回 error_analysis。"""
    unique_ids: list[int] = []
    for mid in mistake_ids:
        if isinstance(mid, int) and mid > 0 and mid not in unique_ids:
            unique_ids.append(mid)

    if not unique_ids:
        return

    for mid in unique_ids:
        try:
            with SessionLocal() as db:
                record = db.get(MistakeRecord, mid)
                if record is None:
                    continue
                if extract_explicit_tags(record.error_analysis):
                    continue
                snapshot = {
                    "subject": record.subject or "通用课程",
                    "question": record.question,
                    "options_json": record.options_json,
                    "user_answer": record.user_answer,
                    "correct_answer": record.correct_answer,
                    "error_analysis": record.error_analysis or "",
                }

            try:
                options = json.loads(snapshot["options_json"] or "[]")
                if not isinstance(options, list):
                    options = []
            except (json.JSONDecodeError, TypeError):
                options = []

            tags: list[str] = []
            diagnosis = ""
            try:
                raw_resp = llm_complete(
                    prompt=_build_tagging_prompt(
                        subject=snapshot["subject"],
                        question=snapshot["question"],
                        options=[str(o) for o in options],
                        user_answer=snapshot["user_answer"],
                        correct_answer=snapshot["correct_answer"],
                        current_analysis=snapshot["error_analysis"],
                    ),
                    system_prompt="你是一位擅长错因归纳的特级教师，只输出规范 JSON 对象。",
                    temperature=0.2,
                    max_tokens=512,
                    timeout=min(15.0, float(settings.LLM_TIMEOUT)),
                    expect_json=True,
                    json_root="object",
                    fast=True,
                    scene="tag_mistake",
                )
                parsed = _extract_json_object_payload(raw_resp)
                raw_tags = parsed.get("tags")
                if isinstance(raw_tags, list):
                    tags = [
                        str(t).strip()[:20]
                        for t in raw_tags
                        if 2 <= len(str(t).strip()) <= 20
                    ][:2]
                diagnosis = str(parsed.get("diagnosis") or "").strip()[:300]
            except Exception as llm_exc:  # noqa: BLE001 大模型异常时自动回退到规则标签器
                logger.warning(
                    "[ANALYSIS] 错题 %s 大模型打标降级到规则标签：%s",
                    mid,
                    llm_exc,
                )

            if not tags:
                tags = infer_fallback_tags(
                    snapshot["question"],
                    snapshot["error_analysis"],
                    snapshot["subject"],
                )

            base_detail = strip_tag_header(snapshot["error_analysis"])
            if diagnosis and diagnosis not in base_detail:
                combined_detail = f"{diagnosis}（{base_detail}）" if base_detail else diagnosis
            else:
                combined_detail = base_detail

            tagged_analysis = format_tagged_error_analysis(tags, combined_detail)

            with SessionLocal() as db:
                record = db.get(MistakeRecord, mid)
                if record is not None:
                    record.error_analysis = tagged_analysis
                    db.commit()

            logger.info("[ANALYSIS] 错题 %s 已打标：%s", mid, tags)
        except Exception:  # noqa: BLE001 后台任务容错兜底
            logger.exception("[ANALYSIS] 错题 %s 后台打标失败", mid)


def _tag_core(tag: str) -> str:
    """提取错因标签核心词干，用于近义错因聚类归并。"""
    cleaned = _STRIP_NOISE_RE.sub("", tag).lower()
    for suffix in (
        "相关问题",
        "问题",
        "错误",
        "误区",
        "偏差",
        "概念",
        "理解",
        "辨析",
        "混淆",
        "分析",
        "未考虑",
    ):
        if cleaned.endswith(suffix) and len(cleaned) > len(suffix) + 1:
            cleaned = cleaned[: -len(suffix)]
    return cleaned or tag.strip().lower()


def _char_bigrams(text: str) -> set[str]:
    clean = _STRIP_NOISE_RE.sub("", text).lower()
    if len(clean) <= 1:
        return {clean} if clean else set()
    return {clean[i : i + 2] for i in range(len(clean) - 1)}


def _bigram_jaccard(a: str, b: str) -> float:
    sa = _char_bigrams(a)
    sb = _char_bigrams(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def _common_prefix_len(a: str, b: str) -> int:
    limit = min(len(a), len(b))
    idx = 0
    while idx < limit and a[idx] == b[idx]:
        idx += 1
    return idx


def _tags_belong_same_cluster(tag_a: str, tag_b: str) -> bool:
    """自研近义标签聚类判据：词干一致 / 前缀包含 / 高双元组相似度。"""
    core_a = _tag_core(tag_a)
    core_b = _tag_core(tag_b)
    if core_a == core_b:
        return True

    shorter, longer = (core_a, core_b) if len(core_a) <= len(core_b) else (core_b, core_a)
    if len(shorter) >= 2 and longer.startswith(shorter):
        return True

    if _common_prefix_len(core_a, core_b) >= 4:
        return True

    return _bigram_jaccard(tag_a, tag_b) >= 0.40


def _serialize_rescue_pack(pack: RescuePack) -> dict[str, object]:
    try:
        weak_points = json.loads(pack.weak_points_json or "[]")
        if not isinstance(weak_points, list):
            weak_points = []
    except (json.JSONDecodeError, TypeError):
        weak_points = []

    try:
        related_ids = json.loads(pack.related_mistake_ids_json or "[]")
        if not isinstance(related_ids, list):
            related_ids = []
    except (json.JSONDecodeError, TypeError):
        related_ids = []

    return {
        "id": pack.id,
        "subject": pack.subject,
        "weak_points": [str(item) for item in weak_points],
        "related_mistake_ids": [int(x) for x in related_ids if isinstance(x, int)],
        "markdown": pack.markdown_content,
        "created_at": format_utc_iso(pack.created_at),
    }


def analyze_weak_points(
    db: Session,
    *,
    subject: str | None = None,
    top_k: int = 3,
) -> dict[str, object]:
    """自研错因聚类分析算法：对错题标签归一化聚类，统计占比最高的 Top 3 薄弱点。"""
    backfill_legacy_mistakes(db)

    query = (
        select(MistakeRecord)
        .where(MistakeRecord.wrong_count > 0)
        .order_by(MistakeRecord.weight.desc(), MistakeRecord.id.desc())
    )
    clean_subject = (subject or "").strip()
    if clean_subject and clean_subject != "全部科目":
        query = query.where(MistakeRecord.subject == clean_subject)

    records = db.scalars(query.limit(500)).all()
    total_mistakes = len(records)

    pack_query = select(RescuePack).order_by(RescuePack.id.desc())
    if clean_subject and clean_subject != "全部科目":
        pack_query = pack_query.where(RescuePack.subject == clean_subject)
    latest_pack = db.scalars(pack_query.limit(1)).first()

    if total_mistakes == 0:
        return {
            "total_mistakes": 0,
            "tagged_mistakes": 0,
            "top_weak_points": [],
            "summary": "当前暂无错题记录，完成随堂小测或模拟考试后将自动提炼你的核心薄弱点。",
            "latest_rescue_pack": _serialize_rescue_pack(latest_pack) if latest_pack else None,
        }

    # 第一步：提取所有错题的标签列表及频次
    raw_tag_counts: Counter[str] = Counter()
    record_tags_map: dict[int, list[str]] = {}
    record_by_id: dict[int, MistakeRecord] = {}
    ai_tagged_count = 0

    for record in records:
        record_by_id[record.id] = record
        explicit = extract_explicit_tags(record.error_analysis)
        if explicit:
            ai_tagged_count += 1
            tags = explicit
        else:
            tags = infer_fallback_tags(
                record.question,
                record.error_analysis,
                record.subject,
            )
        record_tags_map[record.id] = tags
        for tag in tags:
            raw_tag_counts[tag] += 1

    # 第二步：按原始标签出现频次降序贪心聚类，归并近义错因
    clusters: list[dict[str, object]] = []
    tag_to_cluster_idx: dict[str, int] = {}

    for tag, _count in sorted(
        raw_tag_counts.items(),
        key=lambda kv: (-kv[1], len(kv[0]), kv[0]),
    ):
        matched_idx: int | None = None
        for idx, cluster in enumerate(clusters):
            rep = str(cluster["rep_tag"])
            aliases = cluster["aliases"]
            assert isinstance(aliases, list)
            if _tags_belong_same_cluster(tag, rep) or any(
                _tags_belong_same_cluster(tag, str(alias)) for alias in aliases
            ):
                matched_idx = idx
                break

        if matched_idx is None:
            matched_idx = len(clusters)
            clusters.append(
                {
                    "rep_tag": tag,
                    "aliases": [tag],
                    "mistake_ids": set(),
                    "subjects": set(),
                    "latest_id": 0,
                }
            )
        else:
            aliases = clusters[matched_idx]["aliases"]
            assert isinstance(aliases, list)
            if tag not in aliases:
                aliases.append(tag)
        tag_to_cluster_idx[tag] = matched_idx

    # 第三步：按去重错题 ID 映射回簇，避免同一道题两个同簇标签被重复计次
    for record in records:
        seen_clusters_for_record: set[int] = set()
        for tag in record_tags_map.get(record.id, []):
            c_idx = tag_to_cluster_idx[tag]
            if c_idx in seen_clusters_for_record:
                continue
            seen_clusters_for_record.add(c_idx)
            cluster = clusters[c_idx]
            mids = cluster["mistake_ids"]
            subjs = cluster["subjects"]
            assert isinstance(mids, set)
            assert isinstance(subjs, set)
            mids.add(record.id)
            if record.subject:
                subjs.add(record.subject)
            cluster["latest_id"] = max(int(cluster["latest_id"]), record.id)

    # 第四步：排序取 Top K（最多 3 个）并输出代表错题
    ranked_clusters = sorted(
        clusters,
        key=lambda c: (
            -len(c["mistake_ids"]),  # type: ignore[arg-type]
            -int(c["latest_id"]),
            str(c["rep_tag"]),
        ),
    )[: max(1, min(5, top_k))]

    top_weak_points: list[dict[str, object]] = []
    for rank, cluster in enumerate(ranked_clusters, start=1):
        mids_set = cluster["mistake_ids"]
        subjs_set = cluster["subjects"]
        aliases = cluster["aliases"]
        assert isinstance(mids_set, set)
        assert isinstance(subjs_set, set)
        assert isinstance(aliases, list)

        sorted_mids = sorted(mids_set, reverse=True)
        count = len(sorted_mids)
        percentage = round(count * 100 / total_mistakes)
        sample_questions = [
            {
                "id": mid,
                "question": record_by_id[mid].question,
                "subject": record_by_id[mid].subject,
                "user_answer": record_by_id[mid].user_answer,
                "correct_answer": record_by_id[mid].correct_answer,
            }
            for mid in sorted_mids[:3]
            if mid in record_by_id
        ]

        top_weak_points.append(
            {
                "rank": rank,
                "label": str(cluster["rep_tag"]),
                "merged_aliases": aliases,
                "mistake_count": count,
                "percentage": percentage,
                "subjects": sorted(subjs_set),
                "mistake_ids": sorted_mids,
                "sample_questions": sample_questions,
            }
        )

    top_summary_parts = [
        f"「{item['label']}」（占比 {item['percentage']}%）"
        for item in top_weak_points[:2]
    ]
    summary = (
        f"共诊断 {total_mistakes} 条错题，当前最突出的高频薄弱点为 {' 与 '.join(top_summary_parts)}。"
        if top_summary_parts
        else f"共诊断 {total_mistakes} 条错题。"
    )

    return {
        "total_mistakes": total_mistakes,
        "tagged_mistakes": ai_tagged_count,
        "top_weak_points": top_weak_points,
        "summary": summary,
        "latest_rescue_pack": (
            _serialize_rescue_pack(latest_pack) if latest_pack else None
        ),
    }


def _build_rescue_pack_prompt(
    weak_points: list[str],
    sample_context: str,
) -> str:
    clean_wps = [wp.strip() for wp in weak_points if wp.strip()][:3]
    if len(clean_wps) >= 2:
        wp_lead = (
            f"用户当前最大的薄弱点是【{clean_wps[0]}】和【{clean_wps[1]}】。"
            "请针对这两个核心漏洞，生成一份‘急救包’（包含原理精讲和 3 道极易错题），以 Markdown 格式返回。"
        )
        if len(clean_wps) == 3:
            wp_lead += f"（如篇幅允许，请一并兼顾第3薄弱点【{clean_wps[2]}】。）"
    else:
        single = clean_wps[0] if clean_wps else "核心概念混淆"
        wp_lead = (
            f"用户当前最大的薄弱点是【{single}】。"
            "请针对这一核心漏洞，生成一份‘急救包’（包含原理精讲和 3 道极易错题），以 Markdown 格式返回。"
        )

    return (
        f"{wp_lead}\n\n"
        "严格输出结构（使用规范 Markdown）：\n"
        "1. `## 一、核心漏洞原理精讲`：直击为什么老在这类题上丢分，对比易混点与底层原理，关键代码与符号（如 `*p`、`&a`、`->`）请用反引号准确标出。\n"
        "2. `## 二、3 道极易错特训题`：请基于提供的内容出题。如果内容超出了标准大学课本范围，请如实针对该知识点出题，严禁强行套用课本框架。保持客观和真实。命制 3 道最容易踩坑的典型选择题，每题给出题干与 `A.`、`B.`、`C.`、`D.` 四个选项，并在每题下方使用引用块 `> **答案与防踩坑解析**：...` 给出正解与避坑口诀。\n"
        "3. `## 三、考前 30 秒防错清单`：列出 3 条考场一眼识别陷阱的核对口诀。\n\n"
        "以下为用户真实错题上下文参考：\n"
        f"{sample_context}"
    )


def generate_rescue_pack(
    db: Session,
    *,
    weak_points: list[str] | None = None,
    subject: str | None = None,
) -> dict[str, object]:
    """根据用户高频薄弱点生成 Markdown 格式的「薄弱点急救包」并持久化。"""
    analysis = analyze_weak_points(db, subject=subject, top_k=3)
    if int(analysis["total_mistakes"]) == 0:
        raise ValueError("当前错题本为空，先完成随堂小测或模拟测试后再生成急救包吧")

    top_items = analysis["top_weak_points"]
    assert isinstance(top_items, list)

    chosen_labels: list[str] = []
    if weak_points:
        chosen_labels = [wp.strip() for wp in weak_points if wp.strip()][:3]
    if not chosen_labels:
        chosen_labels = [str(item["label"]) for item in top_items[:2] if item.get("label")]

    if not chosen_labels:
        chosen_labels = ["核心概念混淆"]

    related_ids: list[int] = []
    for item in top_items:
        label = str(item.get("label") or "")
        if any(
            chosen == label or _tags_belong_same_cluster(chosen, label)
            for chosen in chosen_labels
        ):
            for mid in item.get("mistake_ids") or []:
                if isinstance(mid, int) and mid not in related_ids:
                    related_ids.append(mid)

    if related_ids:
        sample_records = db.scalars(
            select(MistakeRecord)
            .where(
                MistakeRecord.id.in_(related_ids[:8]),
                MistakeRecord.wrong_count > 0,
            )
            .order_by(MistakeRecord.weight.desc(), MistakeRecord.id.desc())
        ).all()
    else:
        sample_records = db.scalars(
            select(MistakeRecord)
            .where(MistakeRecord.wrong_count > 0)
            .order_by(MistakeRecord.weight.desc(), MistakeRecord.id.desc())
            .limit(6)
        ).all()
        related_ids = [r.id for r in sample_records]

    sample_lines = [
        f"- 【{r.subject}】题干：{r.question}｜错选：{r.user_answer or '未作答'}｜正解：{r.correct_answer}｜诊断：{strip_tag_header(r.error_analysis)}"
        for r in sample_records
    ]
    sample_context = "\n".join(sample_lines) or "（暂无附加原题文本）"

    resolved_subject = (subject or "").strip()
    if not resolved_subject or resolved_subject == "全部科目":
        subjs = [r.subject for r in sample_records if r.subject and r.subject != "通用课程"]
        resolved_subject = subjs[0] if len(set(subjs)) == 1 else "综合复习"

    prompt = _build_rescue_pack_prompt(chosen_labels, sample_context)
    system_prompt = (
        "你是一位拥有20年一线冲刺辅导经验的特级教师，语言犀利直白、直击错因本质，"
        "擅长用结构化 Markdown 写出让考生一看就醒悟的原理精讲与极易错题。"
    )

    logger.info(
        "[ANALYSIS] 开始生成薄弱点急救包：weak_points=%s, subject=%s",
        chosen_labels,
        resolved_subject,
    )
    markdown = llm_complete(
        prompt=prompt,
        system_prompt=system_prompt,
        temperature=0.35,
        max_tokens=4096,
        timeout=settings.LLM_TIMEOUT,
        scene="generate_rescue_pack",
    ).strip()

    if not markdown:
        raise RuntimeError("大模型未返回有效的急救包内容")

    pack = RescuePack(
        subject=resolved_subject,
        weak_points_json=json.dumps(chosen_labels, ensure_ascii=False),
        related_mistake_ids_json=json.dumps(related_ids, ensure_ascii=False),
        markdown_content=markdown,
    )
    db.add(pack)
    db.commit()
    db.refresh(pack)
    logger.info("[ANALYSIS] 薄弱点急救包生成完成并落库：pack_id=%s", pack.id)
    return _serialize_rescue_pack(pack)
