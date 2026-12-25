"""自适应分页规划器与长课无损分批合并纯算法模块。

职责边界：
- 零外部 SDK / 数据库 / 网络依赖，100% 确定性纯函数；
- 按录音有效信息量动态计算建议页数区间（极短 1–3 页、中等 4–12 页、超长 12–36 页）；
- 超长逐字稿按自然段落/句界均衡切分，并生成只读前情衔接（overlap_prefix）与课件比例切片；
- 合并多批分镜时做跨块边界去重、全局连续重排 segment_id、测验密度均衡与安全上限保护。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from difflib import SequenceMatcher

SHORT_TRANSCRIPT_MAX_CHARS = 1200
LONG_TRANSCRIPT_THRESHOLD = 8000
STORYBOARD_MAX_TOTAL_SEGMENTS = 36
STORYBOARD_CHUNK_TARGET_CHARS = 5500
STORYBOARD_CHUNK_OVERLAP_CHARS = 280
STORYBOARD_MAX_CHUNKS = 8

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_NORMALIZE_FINGERPRINT_RE = re.compile(r"[\s\W_]+", re.UNICODE)
_SYMBOL_TOKEN_RE = re.compile(r"[0-9]+|[A-Za-z_][A-Za-z0-9_]*")
_SENTENCE_UNIT_RE = re.compile(r".+?(?:[。！？!?；;]+|\n|$)", re.DOTALL)
_CLAUSE_UNIT_RE = re.compile(r".+?(?:[，,、：:]|\s+|$)", re.DOTALL)
_PPT_SLIDE_SPLIT_RE = re.compile(r"(?m)(?=^##\s*第\s*\d+\s*页)")


@dataclass(frozen=True)
class TranscriptChunk:
    """单个分镜/笔记处理批次的输入切片与动态分页预算。"""

    index: int
    total_chunks: int
    text: str
    overlap_prefix: str
    ppt_slice: str
    image_slice: str
    min_segments: int
    max_segments: int
    target_speech_chars: tuple[int, int]
    tier: str  # "short" | "medium" | "long"

    @property
    def is_chunked(self) -> bool:
        return self.total_chunks > 1


def recommend_segment_range(char_count: int) -> tuple[int, int]:
    """根据逐字稿有效字数计算动态建议板书页数区间 (min_segments, max_segments)。

    规则：
    - 极短录音 (< 1200 字)：1–3 页（<= 250 字为 1–2 页，0 字为 1–1 页），绝不强凑 5 页；
    - 中等课堂 (1200–8000 字)：4–12 页，按字数平滑递增；
    - 超长课堂 (> 8000 字)：自然扩展至 12–36 页，封顶 36 页防异常死循环。
    """
    chars = max(0, int(char_count))
    if chars == 0:
        return (1, 1)
    if chars <= 150:
        return (1, 2)
    if chars < SHORT_TRANSCRIPT_MAX_CHARS:
        return (1, 3)
    if chars <= LONG_TRANSCRIPT_THRESHOLD:
        min_seg = min(8, 4 + (chars - SHORT_TRANSCRIPT_MAX_CHARS) // 1600)
        max_seg = min(12, 6 + (chars - SHORT_TRANSCRIPT_MAX_CHARS) // 1100)
        max_seg = min(12, max(min_seg + 1, max_seg))
        return (min_seg, max_seg)

    min_seg = min(26, max(10, round(chars / 1150)))
    max_seg = min(STORYBOARD_MAX_TOTAL_SEGMENTS, max(12, round(chars / 750)))
    max_seg = min(STORYBOARD_MAX_TOTAL_SEGMENTS, max(min_seg + 2, max_seg))
    return (min_seg, max_seg)


def _classify_tier(char_count: int) -> str:
    if char_count < SHORT_TRANSCRIPT_MAX_CHARS:
        return "short"
    if char_count <= LONG_TRANSCRIPT_THRESHOLD:
        return "medium"
    return "long"


def _estimate_speech_char_budget(min_segments: int, max_segments: int, *, tier: str) -> tuple[int, int]:
    """按页数区间给出合理的口播字数参考范围，短录音不设虚高下限。"""
    if tier == "short":
        low = max(60, min_segments * 70)
        high = max(low + 120, max_segments * 170)
        return (low, high)
    low = max(240, min_segments * 95)
    high = max(low + 260, max_segments * 190)
    return (low, high)


def _split_into_atomic_units(text: str, *, max_unit_chars: int = 1200) -> list[str]:
    """把长文本拆成完整句子单元（尽量保留段落换行），严禁从句子中间截断。"""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []

    paragraphs = [p.strip() for p in re.split(r"\n{2,}", normalized) if p.strip()]
    units: list[str] = []

    for para_idx, para in enumerate(paragraphs):
        raw_sentences = [
            match.group(0).strip()
            for match in _SENTENCE_UNIT_RE.finditer(para)
            if match.group(0).strip()
        ]
        if not raw_sentences:
            raw_sentences = [para]

        para_units: list[str] = []
        for sentence in raw_sentences:
            if len(sentence) <= max_unit_chars:
                para_units.append(sentence)
                continue
            # 极端无标点超长段：退化到逗号/空格切分，仍尽量不截断词组
            clauses = [
                match.group(0).strip()
                for match in _CLAUSE_UNIT_RE.finditer(sentence)
                if match.group(0).strip()
            ]
            buf = ""
            for clause in clauses:
                if buf and len(buf) + len(clause) > max_unit_chars:
                    para_units.append(buf)
                    buf = clause
                elif not buf and len(clause) > max_unit_chars:
                    for offset in range(0, len(clause), max_unit_chars):
                        para_units.append(clause[offset : offset + max_unit_chars])
                else:
                    buf += clause
            if buf:
                para_units.append(buf)

        if para_units and para_idx < len(paragraphs) - 1:
            para_units[-1] = para_units[-1] + "\n\n"
        units.extend(para_units)

    return units


def _pack_units_balanced(
    units: list[str],
    *,
    num_chunks: int,
) -> list[str]:
    """把完整句子单元均衡装入 num_chunks 个分块，不切断句子且不留极小尾块。"""
    if not units or num_chunks <= 1:
        merged = "".join(units).strip()
        return [merged] if merged else []

    total_chars = sum(len(u) for u in units)
    chunks: list[str] = []
    cur_units: list[str] = []
    cur_len = 0
    committed_chars = 0

    for idx, unit in enumerate(units):
        remaining_chunks = num_chunks - len(chunks)
        if remaining_chunks <= 1:
            cur_units.append(unit)
            cur_len += len(unit)
            continue

        remaining_units = len(units) - idx
        remaining_chars = total_chars - committed_chars
        ideal = remaining_chars / remaining_chunks

        # 保证后面每个分块至少还能分到 1 个句子单元
        if cur_units and remaining_units <= remaining_chunks - 1:
            chunks.append("".join(cur_units).strip())
            committed_chars += cur_len
            cur_units = [unit]
            cur_len = len(unit)
            continue

        if cur_units and cur_len >= ideal * 0.65:
            overshoot = abs((cur_len + len(unit)) - ideal)
            undershoot = abs(cur_len - ideal)
            if cur_len + len(unit) > ideal * 1.25 or overshoot > undershoot:
                chunks.append("".join(cur_units).strip())
                committed_chars += cur_len
                cur_units = [unit]
                cur_len = len(unit)
                continue

        cur_units.append(unit)
        cur_len += len(unit)

    if cur_units:
        tail = "".join(cur_units).strip()
        if tail:
            chunks.append(tail)

    return chunks


def _extract_tail_overlap(prev_text: str, *, max_chars: int = STORYBOARD_CHUNK_OVERLAP_CHARS) -> str:
    """从上一段末尾提取完整句子作为只读上下文衔接，确保 overlap 原样出自上一段。"""
    cleaned = prev_text.strip()
    if not cleaned:
        return ""

    # 从原始文本的句界切分点直接回溯切片，保证返回值 100% 是 cleaned 的原样子串
    end_positions = [0]
    for match in _SENTENCE_UNIT_RE.finditer(cleaned):
        if match.group(0).strip():
            end_positions.append(match.end())
    if end_positions[-1] != len(cleaned):
        end_positions.append(len(cleaned))

    best_start: int | None = None
    for pos in reversed(end_positions[:-1]):
        candidate = cleaned[pos:].strip()
        if not candidate:
            continue
        if len(candidate) <= max_chars:
            best_start = pos
        else:
            if best_start is None and len(candidate) <= int(max_chars * 1.6):
                best_start = pos
            break

    if best_start is not None:
        return cleaned[best_start:].strip()
    return cleaned[-max_chars:].strip()


def _slice_ppt_for_chunk(ppt_text: str, chunk_idx: int, total_chunks: int) -> str:
    """按分块位置为当前批次分配对应 PPT 课件页面（含相邻 1 页缓冲）。"""
    cleaned = (ppt_text or "").strip()
    if not cleaned:
        return ""
    if total_chunks <= 1:
        return cleaned[:12000]
    if len(cleaned) <= 3500:
        return cleaned

    slides = [s.strip() for s in _PPT_SLIDE_SPLIT_RE.split(cleaned) if s.strip()]
    if len(slides) >= 2:
        total_slides = len(slides)
        start = math.floor(chunk_idx * total_slides / total_chunks)
        end = math.ceil((chunk_idx + 1) * total_slides / total_chunks)
        lo = max(0, start - 1)
        hi = min(total_slides, max(lo + 1, end + 1))
        return "\n\n".join(slides[lo:hi])[:5000]

    return slice_aux_text_for_chunk(
        cleaned,
        chunk_idx,
        total_chunks,
        single_limit=12000,
        full_repeat_limit=3500,
        chunk_limit=5000,
    )


def slice_aux_text_for_chunk(
    aux_text: str,
    chunk_idx: int,
    total_chunks: int,
    *,
    single_limit: int = 10000,
    full_repeat_limit: int = 3000,
    chunk_limit: int = 4500,
) -> str:
    """按分块位置把补充图片说明或长笔记按段落/句界比例切片，短内容则全量透传。"""
    cleaned = (aux_text or "").strip()
    if not cleaned:
        return ""
    if total_chunks <= 1:
        return cleaned[:single_limit]
    if len(cleaned) <= full_repeat_limit:
        return cleaned

    units = _split_into_atomic_units(cleaned, max_unit_chars=800)
    if len(units) <= 1:
        total_len = len(cleaned)
        start = max(0, math.floor(chunk_idx * total_len / total_chunks) - 150)
        end = min(total_len, math.ceil((chunk_idx + 1) * total_len / total_chunks) + 150)
        return cleaned[start:end].strip()[:chunk_limit]

    total_units = len(units)
    start = math.floor(chunk_idx * total_units / total_chunks)
    end = math.ceil((chunk_idx + 1) * total_units / total_chunks)
    lo = max(0, start - 1)
    hi = min(total_units, max(lo + 1, end + 1))
    return "".join(units[lo:hi]).strip()[:chunk_limit]


def plan_transcript_chunks(
    transcript: str,
    ppt_text: str = "",
    image_notes: str = "",
    *,
    long_threshold: int = LONG_TRANSCRIPT_THRESHOLD,
    target_chunk_chars: int = STORYBOARD_CHUNK_TARGET_CHARS,
    overlap_chars: int = STORYBOARD_CHUNK_OVERLAP_CHARS,
    max_chunks: int = STORYBOARD_MAX_CHUNKS,
) -> list[TranscriptChunk]:
    """根据逐字稿、PPT 与图片笔记规划单批直出或超长课无损分批方案。"""
    clean_transcript = (transcript or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    clean_ppt = (ppt_text or "").strip()
    clean_images = (image_notes or "").strip()

    transcript_chars = len(clean_transcript)
    # 若逐字稿为空（罕见纯课件/纯图片任务），以课件与图片长度估算页数；有逐字稿时以逐字稿为主锚点
    if transcript_chars == 0:
        effective_chars = len(clean_ppt) + len(clean_images)
    else:
        effective_chars = transcript_chars

    total_min, total_max = recommend_segment_range(effective_chars)
    tier = _classify_tier(effective_chars)

    # 短课与中等课堂：单次直出，零额外延迟
    if transcript_chars <= long_threshold:
        return [
            TranscriptChunk(
                index=1,
                total_chunks=1,
                text=clean_transcript,
                overlap_prefix="",
                ppt_slice=_slice_ppt_for_chunk(clean_ppt, 0, 1),
                image_slice=slice_aux_text_for_chunk(clean_images, 0, 1),
                min_segments=total_min,
                max_segments=total_max,
                target_speech_chars=_estimate_speech_char_budget(
                    total_min, total_max, tier=tier
                ),
                tier=tier,
            )
        ]

    # 超长课堂：按自然句界均衡切分，确保首/中/尾 100% 覆盖且单批长度稳定可控
    num_chunks = min(
        max(2, max_chunks),
        max(2, math.ceil(transcript_chars / max(2000, target_chunk_chars))),
    )
    units = _split_into_atomic_units(clean_transcript)
    raw_chunks = _pack_units_balanced(units, num_chunks=num_chunks)
    if not raw_chunks:
        raw_chunks = [clean_transcript]

    actual_total = len(raw_chunks)
    total_chunk_chars = sum(len(part) for part in raw_chunks) or 1
    planned: list[TranscriptChunk] = []

    for idx, chunk_text in enumerate(raw_chunks):
        weight = len(chunk_text) / total_chunk_chars
        chunk_min = max(2, round(total_min * weight))
        chunk_max = max(chunk_min + 1, min(10, math.ceil(total_max * weight) + 1))
        overlap = (
            _extract_tail_overlap(raw_chunks[idx - 1], max_chars=overlap_chars)
            if idx > 0
            else ""
        )
        planned.append(
            TranscriptChunk(
                index=idx + 1,
                total_chunks=actual_total,
                text=chunk_text,
                overlap_prefix=overlap,
                ppt_slice=_slice_ppt_for_chunk(clean_ppt, idx, actual_total),
                image_slice=slice_aux_text_for_chunk(clean_images, idx, actual_total),
                min_segments=chunk_min,
                max_segments=chunk_max,
                target_speech_chars=_estimate_speech_char_budget(
                    chunk_min, chunk_max, tier="long"
                ),
                tier="long",
            )
        )

    return planned


def _extract_segment_board_plain(segment: dict[str, object]) -> str:
    beats = segment.get("beats")
    if isinstance(beats, list) and beats:
        parts = [
            str(beat.get("board") or _HTML_TAG_RE.sub(" ", str(beat.get("board_html") or ""))).strip()
            for beat in beats
            if isinstance(beat, dict)
        ]
        joined = " ".join(p for p in parts if p)
        if joined:
            return joined
    html_code = str(segment.get("html_code") or "")
    if html_code:
        return _HTML_TAG_RE.sub(" ", html_code).strip()
    return str(segment.get("board_content") or "").strip()


def _extract_segment_speech_plain(segment: dict[str, object]) -> str:
    intro = str(segment.get("speech_intro") or "").strip()
    if intro:
        return intro
    legacy = str(segment.get("speech_text") or "").strip()
    steps = segment.get("step_by_step")
    if isinstance(steps, list) and steps:
        step_text = "".join(
            str(step.get("speech_text") or "") for step in steps if isinstance(step, dict)
        )
        return (legacy + step_text).strip()
    return legacy


def _norm_fingerprint(text: str) -> str:
    return _NORMALIZE_FINGERPRINT_RE.sub("", text or "").lower()


def _is_duplicate_segment(
    candidate: dict[str, object],
    existing: dict[str, object],
) -> bool:
    cand_board_raw = _extract_segment_board_plain(candidate)
    prev_board_raw = _extract_segment_board_plain(existing)
    cand_board = _norm_fingerprint(cand_board_raw)
    prev_board = _norm_fingerprint(prev_board_raw)
    if len(cand_board) >= 12 and cand_board == prev_board:
        return True

    # 不同编号/公式符号（如例题 1 与例题 2、f_1 与 f_2）属于不同知识点，严禁误判重复
    cand_tokens = _SYMBOL_TOKEN_RE.findall(cand_board_raw)
    prev_tokens = _SYMBOL_TOKEN_RE.findall(prev_board_raw)
    if (cand_tokens or prev_tokens) and cand_tokens != prev_tokens:
        return False

    cand_speech = _norm_fingerprint(_extract_segment_speech_plain(candidate))[:300]
    prev_speech = _norm_fingerprint(_extract_segment_speech_plain(existing))[:300]
    if not cand_board or not prev_board or not cand_speech or not prev_speech:
        return False

    board_ratio = SequenceMatcher(None, cand_board[:240], prev_board[:240]).ratio()
    speech_ratio = SequenceMatcher(None, cand_speech, prev_speech).ratio()
    return board_ratio >= 0.90 and speech_ratio >= 0.88


def summarize_segment_topics(
    segments: list[dict[str, object]],
    *,
    limit: int = 4,
) -> list[str]:
    """提炼前序分块末尾若干页的主题标签，供下一批衔接且避免重复出页。"""
    topics: list[str] = []
    for seg in segments[-limit:]:
        board_plain = ""
        beats = seg.get("beats")
        if isinstance(beats, list) and beats and isinstance(beats[0], dict):
            board_plain = str(beats[0].get("board") or "").strip()
        if not board_plain:
            board_plain = _extract_segment_speech_plain(seg)[:28]
        cleaned = re.sub(r"\s+", " ", board_plain).strip()[:40]
        if cleaned:
            topics.append(cleaned)
    return topics


def merge_chunk_storyboards(
    chunk_storyboards: list[list[dict[str, object]]],
    *,
    max_total_segments: int = STORYBOARD_MAX_TOTAL_SEGMENTS,
) -> list[dict[str, object]]:
    """无损合并多分块分镜：跨块去重、上限均匀保护、测验密度校准与连续页码重排。"""
    merged: list[dict[str, object]] = []

    for batch_idx, batch in enumerate(chunk_storyboards):
        if not batch:
            continue
        prev_tail_end = len(merged)
        prev_tail_start = max(0, prev_tail_end - 2)
        for seg_pos, raw_seg in enumerate(batch):
            if not isinstance(raw_seg, dict):
                continue
            seg = dict(raw_seg)
            # 仅对跨块边界（后一批前 2 页 vs 前一批末 2 页）做重叠去重，绝不误删同批并列例题
            dup_index: int | None = None
            if batch_idx > 0 and seg_pos < 2 and prev_tail_end > prev_tail_start:
                for idx in range(prev_tail_start, prev_tail_end):
                    if _is_duplicate_segment(seg, merged[idx]):
                        dup_index = idx
                        break

            if dup_index is not None:
                prev_len = len(_extract_segment_speech_plain(merged[dup_index])) + len(
                    _extract_segment_board_plain(merged[dup_index])
                )
                new_len = len(_extract_segment_speech_plain(seg)) + len(
                    _extract_segment_board_plain(seg)
                )
                if new_len > int(prev_len * 1.25):
                    merged[dup_index] = seg
                continue

            merged.append(seg)

    if not merged:
        return []

    # 极端超长防异常死循环保护：均匀采样保留首/中/尾，绝不粗暴砍掉整段课尾
    if len(merged) > max_total_segments > 0:
        total = len(merged)
        if max_total_segments == 1:
            selected_indices = [0]
        else:
            raw_indices = [
                round(i * (total - 1) / (max_total_segments - 1))
                for i in range(max_total_segments)
            ]
            selected_indices = list(dict.fromkeys(raw_indices))
        merged = [merged[i] for i in selected_indices]

    # 测验密度均衡：长课避免连续两页出题，总题量控制在合理区间
    max_quizzes = max(2, min(6, max(1, len(merged) // 4))) if len(merged) >= 6 else 2
    quiz_count = 0
    last_quiz_idx = -10
    reindexed: list[dict[str, object]] = []

    for idx, seg in enumerate(merged, start=1):
        item = dict(seg)
        item["segment_id"] = idx
        if item.get("quiz") is not None:
            too_close = len(merged) >= 6 and (idx - last_quiz_idx) < 2
            if quiz_count >= max_quizzes or too_close:
                item["quiz"] = None
            else:
                quiz_count += 1
                last_quiz_idx = idx
        reindexed.append(item)

    return reindexed
