"""AI 自动课程命名、收藏内容智能归类与文件夹管理服务。"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models.folder import Folder
from app.services.llm_service import llm_complete

logger = logging.getLogger(__name__)

_INVALID_COURSE_NAME_RE = re.compile(
    r"^(?:"
    r"任务\s*[#＃-]?\s*\d+"
    r"|task\s*[#＃_-]?\s*\d+"
    r"|录音(?:机)?[\s_-]*[\d-]*"
    r"|音频[\s_-]*[\d-]*"
    r"|未命名.*"
    r"|通用课程"
    r"|课堂笔记"
    r"|复习笔记"
    r"|笔记"
    r"|\d+"
    r"|.*\.(?:mp3|wav|m4a|aac|flac|ogg|mp4)$"
    r")$",
    re.IGNORECASE,
)

_GENERIC_HEADINGS = {
    "复习笔记",
    "课堂笔记",
    "核心知识点",
    "知识点总结",
    "课程总结",
    "总结",
    "目录",
    "概述",
    "引言",
}

_CANONICAL_ALIAS_GROUPS: dict[str, tuple[str, ...]] = {
    "高等数学": ("高数", "高等数学", "微积分", "calculus"),
    "线性代数": ("线代", "线性代数", "linearalgebra"),
    "概率论与数理统计": ("概统", "概率论", "概率统计", "概率论与数理统计"),
    "计算机网络": ("计网", "计算机网络", "网络原理"),
    "操作系统": ("os", "操作系统"),
    "数据结构": ("ds", "数据结构", "数据结构与算法"),
    "计算机组成原理": ("计组", "计算机组成原理", "组成原理"),
    "C语言": ("c", "c语言", "c程序设计", "c语言程序设计"),
    "C++": ("cpp", "c++", "c++程序设计"),
    "Python": ("py", "python", "python程序设计"),
    "大学英语": ("英语", "大学英语", "考研英语", "english"),
}


def _format_utc_iso(dt: datetime | None) -> str:
    if dt is None:
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    normalized = (
        dt.replace(tzinfo=timezone.utc)
        if dt.tzinfo is None
        else dt.astimezone(timezone.utc)
    )
    return normalized.isoformat(timespec="seconds")


def _norm_key(name: str) -> str:
    return re.sub(r"[\s·—_-]+", "", (name or "")).lower()


def _canonical_subject_group(name: str) -> str | None:
    key = _norm_key(name)
    if not key:
        return None
    for canonical, aliases in _CANONICAL_ALIAS_GROUPS.items():
        if key in {_norm_key(alias) for alias in aliases}:
            return canonical
    return None


def sanitize_course_name(raw: str) -> str:
    """清洗大模型返回的课程名，拦截“任务26”等编号及无效文件名。"""
    if not raw:
        return ""
    first_line = ""
    for line in raw.splitlines():
        candidate = line.strip()
        if candidate:
            first_line = candidate
            break
    if not first_line:
        return ""

    cleaned = re.sub(
        r"^(?:课程名称|课程名|课程标题|标题|科目|推荐名称)\s*[:：]\s*",
        "",
        first_line,
    )
    cleaned = cleaned.strip("`#*\"'“”《》【】[]()（） \t。，,.")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) < 2 or _INVALID_COURSE_NAME_RE.match(cleaned):
        return ""
    return cleaned[:32]


def _extract_meaningful_heading(notes: str) -> str:
    for line in (notes or "").splitlines():
        stripped = line.strip()
        if not stripped.startswith("#"):
            continue
        heading = re.sub(r"^#+\s*", "", stripped).strip()
        heading = re.sub(
            r"^(?:第[一二三四五六七八九十\d]+[章节讲课节]|[一二三四五六七八九十]+、|\d+(?:\.\d+)*[.、\s]+)",
            "",
            heading,
        ).strip(" *`：:·-")
        if (
            len(heading) >= 2
            and heading not in _GENERIC_HEADINGS
            and not _INVALID_COURSE_NAME_RE.match(heading)
        ):
            return heading[:24]
    return ""


def extract_fallback_course_name(
    *,
    subject: str = "",
    notes: str = "",
    filename: str = "",
) -> str:
    """当 LLM 不可用或输出无效编号时，结合学科与笔记标题生成精炼课程名。"""
    clean_subject = sanitize_course_name(subject)
    if clean_subject == "通用课程":
        clean_subject = ""
    heading = _extract_meaningful_heading(notes)

    if clean_subject and heading:
        if clean_subject.lower() in heading.lower():
            return heading[:32]
        combined = f"{clean_subject}-{heading}"
        return combined[:32]
    if heading:
        return heading[:32]
    if clean_subject:
        return f"{clean_subject}-核心专题"[:32]

    base_name = sanitize_course_name(re.sub(r"\.[^.]+$", "", (filename or "").strip()))
    if base_name:
        return base_name[:32]
    return "课堂精华笔记"


def extract_course_name_from_notes(
    *,
    notes: str,
    subject: str = "",
    ppt_context: str = "",
    filename: str = "",
) -> str:
    """生成笔记后，调用大模型自动提炼精炼课程名（如“C语言-指针与数组”）。"""
    note_sample = (notes or "").strip()[:1800]
    ppt_sample = (ppt_context or "").strip()[:600]
    clean_subject = (subject or "").strip() or "通用课程"

    if not note_sample and not ppt_sample:
        return extract_fallback_course_name(
            subject=clean_subject, notes=notes, filename=filename
        )

    prompt = (
        "请根据下方课堂笔记与课件内容，为这节课提炼一个精炼、专业的课程名称。\n"
        "严格要求：\n"
        "1. 优先采用「学科-核心主题」格式，例如：C语言-指针与数组、高等数学-微积分中值定理、数据结构-二叉树遍历。\n"
        "2. 长度控制在 4 到 20 个汉字/字符之间，信息密度高。\n"
        "3. 绝对禁止输出“任务26”“录音1”“未命名”“课堂笔记”这类无意义编号或文件名！\n"
        "4. 只输出课程名称本身，不要输出解释、前缀、引号或句号。\n\n"
        f"初步识别学科：{clean_subject}\n"
        f"课件摘要：{ppt_sample or '（无）'}\n"
        f"课堂笔记摘要：\n{note_sample}"
    )

    try:
        raw = llm_complete(
            prompt=prompt,
            system_prompt="你是一位严谨的教务与知识库编辑，擅长提炼精准的课程标题。",
            temperature=0.1,
            max_tokens=48,
            timeout=settings.LLM_TIMEOUT,
            scene="extract_course_name",
        )
        cleaned = sanitize_course_name(raw)
        if cleaned:
            return cleaned
    except Exception as exc:  # noqa: BLE001 命名失败不阻断主流程
        logger.warning("[FOLDER] AI 提取课程名失败，启用启发式兜底：%s", exc)

    return extract_fallback_course_name(
        subject=clean_subject, notes=notes, filename=filename
    )


def match_existing_folder(
    candidate_name: str,
    folders: list[Folder],
) -> Folder | None:
    """将候选文件夹名称精准对齐到已有文件夹（支持大小写、空白与学科简称归一化）。"""
    clean_candidate = re.sub(r"\s+", " ", (candidate_name or "")).strip()
    if not clean_candidate or not folders:
        return None

    cand_key = _norm_key(clean_candidate)
    # 1. 精确规范化匹配
    for folder in folders:
        if _norm_key(folder.name) == cand_key:
            return folder

    # 2. 同义简称组匹配（如 高数 <-> 高等数学）
    cand_group = _canonical_subject_group(clean_candidate)
    if cand_group:
        for folder in folders:
            if _canonical_subject_group(folder.name) == cand_group:
                return folder

    # 3. 高置信子串包含匹配（如 C语言程序设计 <-> C语言）
    if len(cand_key) >= 2:
        best: Folder | None = None
        best_score = -1
        for folder in folders:
            f_key = _norm_key(folder.name)
            if len(f_key) < 2:
                continue
            if f_key in cand_key or cand_key in f_key:
                score = min(len(f_key), len(cand_key))
                if score > best_score:
                    best = folder
                    best_score = score
        if best is not None:
            return best

    return None


def _sanitize_folder_name(raw: str) -> str:
    cleaned = re.sub(
        r"^(?:新建文件夹|建议文件夹|文件夹名称|文件夹)\s*[:：]\s*",
        "",
        (raw or "").strip(),
    )
    cleaned = cleaned.strip("`#*\"'“”《》【】[]()（） \t。，,.")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned or _INVALID_COURSE_NAME_RE.match(cleaned):
        return ""
    return cleaned[:32]


def _extract_json_object(raw_text: str) -> dict[str, object] | None:
    cleaned = (raw_text or "").strip()
    if not cleaned:
        return None
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```\s*$", "", cleaned)

    candidates = [cleaned]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        candidates.append(cleaned[start : end + 1])

    for text in candidates:
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return None


def _heuristic_folder_fallback(
    folders: list[Folder],
    *,
    content_title: str,
    content_summary: str,
    subject: str,
) -> tuple[Folder | None, str, str]:
    for probe in (subject, content_title, content_summary[:200]):
        matched = match_existing_folder(probe, folders)
        if matched is not None:
            return matched, matched.name, f"根据内容关键词匹配到现有文件夹「{matched.name}」"

    clean_subject = _sanitize_folder_name(subject)
    if clean_subject and clean_subject != "通用课程":
        return None, clean_subject, f"现有文件夹暂未覆盖，建议新建学科文件夹「{clean_subject}」"

    prefix = re.split(r"[-—:：·|]", content_title.strip())[0].strip()
    clean_prefix = _sanitize_folder_name(prefix)
    if clean_prefix and len(clean_prefix) <= 12:
        return None, clean_prefix, f"根据内容主题建议新建文件夹「{clean_prefix}」"

    return None, "综合学习", "建议新建「综合学习」文件夹归档当前内容"


def recommend_folder_for_content(
    db: Session,
    *,
    content_title: str,
    content_summary: str = "",
    subject: str = "",
    favorite_type: str = "board",
) -> dict[str, object]:
    """调用大模型结合现有文件夹列表与收藏内容，推荐归属文件夹或建议新建文件夹名。"""
    folders = db.scalars(
        select(Folder).order_by(Folder.sort_order.asc(), Folder.id.asc())
    ).all()
    folder_names = [f.name for f in folders]
    folder_list_display = ", ".join(folder_names) if folder_names else "暂无现有文件夹"

    clean_title = (content_title or "").strip()
    clean_subject = (subject or "").strip() or "通用课程"
    clean_summary = re.sub(r"\s+", " ", (content_summary or "")).strip()[:800]
    type_label = "整门课程" if favorite_type == "course" else "单页板书"

    content_desc = clean_title or clean_summary or clean_subject
    if clean_summary and clean_title:
        content_desc = f"{clean_title}（摘要：{clean_summary[:300]}）"

    prompt = (
        f"用户现有文件夹：[{folder_list_display}]。\n"
        f"当前收藏类型：{type_label}\n"
        f"所属学科：{clean_subject}\n"
        f"当前收藏内容：{content_desc}\n\n"
        "请判断它应该放入哪个文件夹。如果不匹配任何一个，请建议创建一个新文件夹名。\n"
        "分类原则：\n"
        "1. 优先复用语义一致或属于同一学科大类的现有文件夹（例如“指针与内存”应放入“C语言”，“微积分中值定理”应放入“高数”）。\n"
        "2. 只有当现有文件夹列表为空，或当前内容明显属于全新学科/专题时，才建议新建简洁的大类文件夹名（2~8字，如“数据结构”、“概率论”）。\n"
        "3. 同时给出一个精炼的收藏显示标题 suggested_title（绝对不要使用“任务26”等编号）。\n"
        "请严格返回纯 JSON 对象：\n"
        "{\n"
        '  "matched_existing": true 或 false,\n'
        '  "folder_name": "归入的现有文件夹名或建议新建的文件夹名",\n'
        '  "reason": "1句简短中文归类理由",\n'
        '  "suggested_title": "精炼的收藏标题"\n'
        "}"
    )

    matched_folder: Folder | None = None
    recommended_name = ""
    reason = ""
    suggested_title = ""

    try:
        raw = llm_complete(
            prompt=prompt,
            system_prompt=(
                "你是一位严谨的知识管理与课程分类助手，擅长精准识别学科归属。"
                "你必须只输出可解析的 JSON 对象。"
            ),
            temperature=0.1,
            max_tokens=256,
            timeout=settings.LLM_TIMEOUT,
            expect_json=True,
            json_root="object",
            scene="recommend_folder",
        )
        parsed = _extract_json_object(raw)
        if parsed is not None:
            raw_folder_name = _sanitize_folder_name(
                str(parsed.get("folder_name") or "")
            )
            reason = str(parsed.get("reason") or "").strip()[:120]
            suggested_title = sanitize_course_name(
                str(parsed.get("suggested_title") or "")
            )
            if raw_folder_name:
                matched_folder = match_existing_folder(raw_folder_name, folders)
                if matched_folder is not None:
                    recommended_name = matched_folder.name
                else:
                    recommended_name = raw_folder_name
    except Exception as exc:  # noqa: BLE001 AI 推荐失败时启用本地启发式兜底
        logger.warning("[FOLDER] AI 智能分类失败，切换启发式兜底：%s", exc)

    if not recommended_name:
        matched_folder, recommended_name, fallback_reason = (
            _heuristic_folder_fallback(
                folders,
                content_title=clean_title,
                content_summary=clean_summary,
                subject=clean_subject,
            )
        )
        if not reason:
            reason = fallback_reason

    if not suggested_title:
        suggested_title = (
            sanitize_course_name(clean_title)
            or extract_fallback_course_name(
                subject=clean_subject, notes=content_summary
            )
        )

    matched_existing = matched_folder is not None
    return {
        "matched_existing": matched_existing,
        "is_new_folder": not matched_existing,
        "folder_id": matched_folder.id if matched_folder else None,
        "folder_name": recommended_name,
        "reason": reason
        or (
            f"内容与「{recommended_name}」高度匹配"
            if matched_existing
            else f"现有文件夹暂无对应分类，建议新建「{recommended_name}」"
        ),
        "suggested_title": suggested_title,
        "existing_folders": [
            {"id": f.id, "name": f.name, "icon": f.icon} for f in folders
        ],
    }


def get_or_create_folder_by_name(
    db: Session,
    name: str,
    *,
    icon: str = "folder",
    description: str = "",
) -> Folder:
    """按名称获取或创建文件夹（先精确/同义查重，不存在则创建）。"""
    clean_name = _sanitize_folder_name(name)
    if not clean_name:
        raise ValueError("文件夹名称不能为空或包含无效字符")

    folders = db.scalars(
        select(Folder).order_by(Folder.sort_order.asc(), Folder.id.asc())
    ).all()
    for folder in folders:
        if _norm_key(folder.name) == _norm_key(clean_name):
            return folder

    matched = match_existing_folder(clean_name, folders)
    if matched is not None:
        return matched

    now = datetime.now(timezone.utc)
    max_order = max((f.sort_order for f in folders), default=-1)
    folder = Folder(
        name=clean_name,
        icon=(icon or "folder").strip()[:32] or "folder",
        description=(description or "").strip()[:255],
        sort_order=max_order + 1,
        created_at=now,
        updated_at=now,
    )
    db.add(folder)
    db.flush()
    return folder


def serialize_folder(
    folder: Folder,
    *,
    item_count: int = 0,
    course_count: int = 0,
    board_count: int = 0,
) -> dict[str, object]:
    """序列化 Folder 对象及统计计数。"""
    return {
        "id": folder.id,
        "name": folder.name,
        "icon": folder.icon or "folder",
        "description": folder.description or "",
        "sort_order": int(folder.sort_order or 0),
        "item_count": item_count,
        "course_count": course_count,
        "board_count": board_count,
        "created_at": _format_utc_iso(folder.created_at),
        "updated_at": _format_utc_iso(folder.updated_at),
    }
