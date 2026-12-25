"""自适应动态分页、长课无损分批 Map-Reduce 与逐字稿强锚定离线单测。

全程 Mock LLM（零付费 API 调用），覆盖短/中/超长三种课堂录音、句界切分、
提示词约束、单块容错、半截 JSON 恢复与上限保护。
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services import audio_processing  # noqa: E402


def _make_segment(idx: int, topic: str, formula: str, *, with_quiz: bool = False) -> dict[str, object]:
    """构造符合线上契约的单个教学分镜 Mock 数据。"""
    speech = (
        f"这一页我们紧扣录音原话来看{topic}，核心结论是{formula}，"
        f"大家做题时务必对照课堂推导步骤逐行核对，不要跳步。"
    )
    segment: dict[str, object] = {
        "segment_id": idx,
        "speech_intro": speech,
        "beats": [
            {
                "speech_text": f"先明确{topic}的定义与前提条件。",
                "board_html": (
                    f"<div class='board-item' data-fx='focus'>"
                    f"<strong>{topic}</strong>：<mark>课堂原话核心定义</mark></div>"
                ),
                "trigger_keywords": [topic[:6], "定义", "前提"],
                "kind": "concept",
            },
            {
                "speech_text": f"记住课堂推导出来的公式{formula}。",
                "board_html": (
                    f"<div class='board-item' data-fx='underline'>"
                    f"<code>{formula}</code></div>"
                ),
                "trigger_keywords": [formula[:8], "公式", "推导"],
                "kind": "formula",
            },
        ],
        "ppt_page": idx,
        "quiz": None,
    }
    if with_quiz:
        segment["quiz"] = {
            "question": f"关于{topic}，以下哪项符合本节课老师讲的结论？",
            "options": [
                f"满足 {formula}",
                "可以忽略边界条件直接套用",
                "与前提条件完全无关",
                "只能在常数函数上成立",
            ],
            "correct_answer": "A",
            "explanation_correct": "漂亮！精准记住结论。",
            "explanation_wrong": f"注意老师课上强调过，{topic}必须满足{formula}，不能丢掉前提条件。",
            "explanation_guess": f"这题选对了，记得再默背一遍{formula}的推导依据。",
        }
    return segment


def _build_numbered_transcript(sentence_count: int, *, markers: dict[int, str] | None = None) -> str:
    """生成带自然句界与段落的模拟课堂逐字稿，可精确插入首/中/尾知识点哨兵。"""
    markers = markers or {}
    paragraphs: list[str] = []
    current_para: list[str] = []
    for idx in range(1, sentence_count + 1):
        extra = markers.get(idx, "")
        sentence = (
            f"第{idx:03d}句老师在黑板上继续拆解例题条件与中间变换过程，"
            f"{extra}这里每一步系数与符号都不能漏掉，请大家在草稿纸上同步演算一遍。"
        )
        current_para.append(sentence)
        if idx % 6 == 0:
            paragraphs.append("".join(current_para))
            current_para = []
    if current_para:
        paragraphs.append("".join(current_para))
    return "\n\n".join(paragraphs)


class AdaptiveSegmentationTestCase(unittest.TestCase):
    """覆盖短/中/超长录音动态分页、句界切分、提示词契约与单块容错。"""

    def test_01_short_transcript_plans_1_to_3_pages_single_shot_no_padding(self) -> None:
        """① 极短录音（~400 字）规划器给出 1–3 页范围且单次直出，不强凑 5 页。"""
        short_transcript = (
            "同学们好，这两分钟我们只讲清楚一件事：C 语言里的指针到底是什么。"
            "很多同学把指针想得很玄乎，其实指针变量里存的就是另一个变量的内存地址。"
            "比如我们写 int a = 10; 再写 int *p = &a; 这里的取地址符号 & 会把变量 a 的首地址交出来，"
            "然后赋给指针变量 p。接下来如果你写 *p = 20; 这个星号叫解引用，"
            "意思是顺着 p 里存的地址找过去，直接把 a 改成 20。记住这两条：& 取地址，* 找内容。"
            "今天这三分钟小节就讲这两个符号，回去把这两行代码亲手敲一遍就行。"
        )
        self.assertGreater(len(short_transcript), 200)
        self.assertLess(len(short_transcript), 1200)

        min_pages, max_pages = audio_processing.recommend_segment_range(len(short_transcript))
        self.assertGreaterEqual(min_pages, 1)
        self.assertLessEqual(max_pages, 3)
        self.assertLessEqual(min_pages, max_pages)

        chunks = audio_processing.plan_transcript_chunks(short_transcript)
        self.assertEqual(len(chunks), 1)
        self.assertFalse(chunks[0].is_chunked)
        self.assertEqual((chunks[0].min_segments, chunks[0].max_segments), (min_pages, max_pages))

        # Mock LLM 只返回 2 页精炼板书（总口播故意 < 300 字，检验系统绝不强行重试凑 5 页）
        mock_response = json.dumps(
            [
                _make_segment(1, "指针本质与取地址符", "int *p = &a;"),
                _make_segment(2, "解引用修改原变量", "*p = 20;"),
            ],
            ensure_ascii=False,
        )
        recorded_calls: list[dict[str, object]] = []

        def _fake_llm_complete(**kwargs: object) -> str:
            recorded_calls.append(dict(kwargs))
            return mock_response

        with patch.object(audio_processing, "llm_complete", side_effect=_fake_llm_complete):
            storyboard = audio_processing._generate_storyboard(
                subject="C语言",
                ppt_context="",
                transcribed_text=short_transcript,
                note_markdown="## 指针本质\n- `int *p = &a;`\n- `*p = 20;`",
            )

        self.assertEqual(len(recorded_calls), 1, "短录音必须单次直出，严禁为了凑字数/凑 5 页重试")
        self.assertEqual(len(storyboard), 2, "短录音只有 2 个真实知识点时必须如实输出 2 页")
        self.assertEqual([seg["segment_id"] for seg in storyboard], [1, 2])

    def test_02_medium_transcript_plans_4_to_12_pages_single_shot(self) -> None:
        """② 中等录音（~4000 字）动态规划 4–12 页区间且单次直出，突破旧 5 页截断。"""
        medium_transcript = _build_numbered_transcript(68)
        self.assertGreaterEqual(len(medium_transcript), 3500)
        self.assertLessEqual(len(medium_transcript), 5000)

        min_pages, max_pages = audio_processing.recommend_segment_range(len(medium_transcript))
        self.assertGreaterEqual(min_pages, 4)
        self.assertLessEqual(max_pages, 12)
        self.assertLess(min_pages, max_pages)

        chunks = audio_processing.plan_transcript_chunks(medium_transcript)
        self.assertEqual(len(chunks), 1)
        self.assertFalse(chunks[0].is_chunked)

        mock_segments = [
            _make_segment(i, f"中课知识点{i}", f"f_{i}(x) = x^{i} + {i}", with_quiz=(i == 4))
            for i in range(1, 8)
        ]
        recorded_calls: list[dict[str, object]] = []

        def _fake_llm_complete(**kwargs: object) -> str:
            recorded_calls.append(dict(kwargs))
            return json.dumps(mock_segments, ensure_ascii=False)

        with patch.object(audio_processing, "llm_complete", side_effect=_fake_llm_complete):
            storyboard = audio_processing._generate_storyboard(
                subject="高等数学",
                ppt_context="## 第 1 页\n极限与连续\n\n## 第 2 页\n导数定义",
                transcribed_text=medium_transcript,
                note_markdown="中等课堂笔记摘要",
            )

        self.assertEqual(len(recorded_calls), 1, "中等录音应走单次直出零额外延迟")
        self.assertEqual(len(storyboard), 7, "中等录音返回 7 页不得被旧 STORYBOARD_SEGMENT_LIMIT=5 截断")
        self.assertEqual([seg["segment_id"] for seg in storyboard], list(range(1, 8)))

    def test_03_long_transcript_chunks_and_merges_losslessly_covering_start_mid_end(self) -> None:
        """③ 超长录音（~22000 字）自动分批调用 Mock LLM，无损合并 > 10 页并覆盖首/中/尾全段。"""
        start_marker = "【首段哨兵】拉格朗日中值定理几何意义与辅助函数构造。"
        mid_marker = "【中段哨兵】泰勒公式带佩亚诺余项的高阶无穷小展开。"
        tail_marker = "【尾段哨兵】傅里叶级数狄利克雷收敛条件与周期延拓。"

        long_transcript = _build_numbered_transcript(
            360,
            markers={
                5: start_marker,
                180: mid_marker,
                355: tail_marker,
            },
        )
        self.assertGreaterEqual(len(long_transcript), 20000)
        self.assertLessEqual(len(long_transcript), 26000)

        long_ppt = "\n\n".join(
            f"## 第 {page} 页\n第 {page} 页课件核心推导内容与例题讲解" for page in range(1, 25)
        )
        chunks = audio_processing.plan_transcript_chunks(
            long_transcript,
            ppt_text=long_ppt,
            image_notes="黑板手写补充：注意区间端点连续性与开区间可导性。",
        )
        self.assertGreaterEqual(len(chunks), 3, "22000 字超长录音应自动切分为至少 3 批")
        self.assertTrue(all(chunk.is_chunked for chunk in chunks))

        # 无损切分校验：拼接所有 chunk.text 完整保留首/中/尾哨兵且无静默截断
        joined = "\n\n".join(chunk.text for chunk in chunks)
        self.assertIn("拉格朗日中值定理几何意义与辅助函数构造", joined)
        self.assertIn("泰勒公式带佩亚诺余项的高阶无穷小展开", joined)
        self.assertIn("傅里叶级数狄利克雷收敛条件与周期延拓", joined)
        self.assertGreaterEqual(len(joined), int(len(long_transcript) * 0.98))

        prompts_seen: list[str] = []

        def _fake_llm_complete(**kwargs: object) -> str:
            prompt = str(kwargs.get("prompt") or "")
            prompts_seen.append(prompt)
            call_idx = len(prompts_seen)
            segs: list[dict[str, object]] = []
            if "拉格朗日中值定理几何意义与辅助函数构造" in prompt:
                segs.append(_make_segment(1, "拉格朗日中值定理几何意义", "f(b)-f(a)=f'(xi)(b-a)"))
            if "泰勒公式带佩亚诺余项的高阶无穷小展开" in prompt:
                segs.append(_make_segment(1, "泰勒公式佩亚诺余项展开", "f(x)=sum f^(k)(x0)/k!*(x-x0)^k+o((x-x0)^n)"))
            if "傅里叶级数狄利克雷收敛条件与周期延拓" in prompt:
                segs.append(_make_segment(1, "傅里叶级数狄利克雷收敛", "S(x)=(f(x+0)+f(x-0))/2"))
            while len(segs) < 4:
                n = len(segs) + 1
                segs.append(
                    _make_segment(
                        n,
                        f"第{call_idx}批知识点{n}",
                        f"Eq_{call_idx}_{n}(x) = {call_idx}x + {n}",
                        with_quiz=(n == 2),
                    )
                )
            return json.dumps(segs, ensure_ascii=False)

        with patch.object(audio_processing, "llm_complete", side_effect=_fake_llm_complete):
            storyboard = audio_processing._generate_storyboard(
                subject="高等数学",
                ppt_context=long_ppt,
                transcribed_text=long_transcript,
                note_markdown="超长课程总览笔记",
                weak_points=[{"question": "中值定理辅助函数怎么设？", "topic": "中值定理"}],
            )

        self.assertEqual(len(prompts_seen), len(chunks), "每个逐字稿分块应精确触发一次 LLM 批次调用")
        self.assertGreater(len(storyboard), 10, "22000 字长课合并后应自然扩展到 > 10 页")
        self.assertEqual([seg["segment_id"] for seg in storyboard], list(range(1, len(storyboard) + 1)))

        merged_blob = json.dumps(storyboard, ensure_ascii=False)
        self.assertIn("拉格朗日中值定理几何意义", merged_blob)
        self.assertIn("泰勒公式佩亚诺余项展开", merged_blob)
        self.assertIn("傅里叶级数狄利克雷收敛", merged_blob)

        # 校验既有前端 JSON 契约完整保留
        for seg in storyboard:
            for key in (
                "segment_id",
                "speech_intro",
                "html_code",
                "animation_trigger",
                "beats",
                "ppt_page",
                "highlight_lines",
                "actions",
                "quiz",
            ):
                self.assertIn(key, seg)
            self.assertTrue(seg["beats"])

        # 历史薄弱点仅在首块注入，不在后续块反复打断
        self.assertIn("历史薄弱点", prompts_seen[0])
        for later_prompt in prompts_seen[1:]:
            self.assertNotIn("历史薄弱点", later_prompt)

    def test_04_chunk_boundaries_respect_sentences_and_merged_ids_are_strictly_sequential(self) -> None:
        """④ 分块切分边界不切断句子，且合并去重后页码/段落序号严格从 1 连续递增。"""
        long_transcript = _build_numbered_transcript(310)
        chunks = audio_processing.plan_transcript_chunks(long_transcript)
        self.assertGreaterEqual(len(chunks), 3)

        sentence_endings = ("。", "！", "？", "!", "?", "；", ";")
        for idx, chunk in enumerate(chunks):
            stripped = chunk.text.rstrip()
            if idx < len(chunks) - 1:
                self.assertTrue(
                    stripped.endswith(sentence_endings),
                    f"第 {idx + 1} 块末尾不应截断句子：{stripped[-30:]!r}",
                )
            if idx == 0:
                self.assertEqual(chunk.overlap_prefix, "")
            else:
                self.assertTrue(chunk.overlap_prefix.strip(), "非首块应携带上一段末尾衔接上下文")
                self.assertIn(chunk.overlap_prefix.strip(), chunks[idx - 1].text)

        # 合并边界去重测试：第 2 块首段与第 1 块末段高度重复时去重，且全局 segment_id 严格连续
        seg_a = audio_processing._normalize_storyboard([_make_segment(1, "牛顿莱布尼茨公式", "int_a^b f(x)dx = F(b)-F(a)")])[0]
        seg_b = audio_processing._normalize_storyboard([_make_segment(2, "变上限积分求导", "d/dx int_a^x f(t)dt = f(x)")])[0]
        seg_b_dup = audio_processing._normalize_storyboard([_make_segment(1, "变上限积分求导", "d/dx int_a^x f(t)dt = f(x)")])[0]
        seg_c = audio_processing._normalize_storyboard([_make_segment(2, "换元积分法凑微分", "int f(g(x))g'(x)dx = F(g(x))+C")])[0]

        merged = audio_processing.merge_chunk_storyboards([[seg_a, seg_b], [seg_b_dup, seg_c]])
        self.assertEqual(len(merged), 3, "跨块重复边界分镜应去重，唯一知识点全部保留")
        self.assertEqual([seg["segment_id"] for seg in merged], [1, 2, 3])

    def test_05_prompts_remove_fixed_5_pages_enforce_transcript_grounding_and_keep_data_fx(self) -> None:
        """⑤ 提示词文本断言：零固定 5 页硬要求、含逐字稿强锚定防编造约束、保留 data-fx 提示。"""
        short_prompt = audio_processing._build_storyboard_prompt(
            subject="数据结构",
            ppt_context="",
            transcribed_text="今天三分钟快速讲一下栈的后进先出特性，push 入栈，pop 出栈。" * 6,
            note_markdown="栈的基本操作",
        )
        medium_prompt = audio_processing._build_storyboard_prompt(
            subject="数据结构",
            ppt_context="## 第 1 页\n二叉树遍历",
            transcribed_text=_build_numbered_transcript(65),
            note_markdown="二叉树前中后序遍历笔记",
        )
        long_chunks = audio_processing.plan_transcript_chunks(_build_numbered_transcript(320))
        chunk_prompt = audio_processing._build_storyboard_prompt(
            subject="操作系统",
            ppt_context="",
            transcribed_text=long_chunks[1].text,
            note_markdown="",
            chunk=long_chunks[1],
            previous_topics=["进程与线程区别", "上下文切换开销"],
        )
        note_prompt = audio_processing._build_prompt(
            subject="操作系统",
            ppt_context="",
            transcribed_text="短录音测试内容" * 40,
        )

        forbidden_phrases = (
            "3 到 5 个",
            "3-5 个",
            "3~5 个",
            "严格包含 3 到 5",
            "固定 5 页",
            "5 个核心知识点",
        )
        for name, prompt_text in (
            ("short_storyboard", short_prompt),
            ("medium_storyboard", medium_prompt),
            ("chunk_storyboard", chunk_prompt),
            ("note_prompt", note_prompt),
        ):
            for phrase in forbidden_phrases:
                self.assertNotIn(phrase, prompt_text, f"{name} 不得再包含固定 5 页/3-5 硬约束：{phrase}")
            self.assertIn("逐字稿", prompt_text, f"{name} 必须明确锚定录音逐字稿")
            self.assertIn("严禁", prompt_text, f"{name} 必须明确禁止脱离录音编造")
            self.assertIn("编造", prompt_text, f"{name} 必须明确禁止编造教材套话")

        for prompt_text in (short_prompt, medium_prompt, chunk_prompt):
            self.assertIn('data-fx="draw|flow|focus|underline|count"', prompt_text)

        self.assertIn("1 到 3", short_prompt)
        self.assertIn("宁少勿凑", short_prompt)
        self.assertIn("仅作上下文参考", chunk_prompt)
        self.assertIn("进程与线程区别", chunk_prompt)

    def test_06_single_chunk_exception_degrades_gracefully_without_ruining_lecture(self) -> None:
        """⑥ 某分块 Mock 抛出异常时其余分块仍安全产出并完整返回，且记录告警日志。"""
        long_transcript = _build_numbered_transcript(340)
        chunks = audio_processing.plan_transcript_chunks(long_transcript)
        self.assertGreaterEqual(len(chunks), 3)

        call_counter = {"n": 0}

        def _flaky_llm_complete(**kwargs: object) -> str:
            del kwargs
            call_counter["n"] += 1
            idx = call_counter["n"]
            if idx == 2:
                raise RuntimeError("模拟第 2 批上游网关 503 超时")
            segs = [
                _make_segment(k, f"第{idx}批稳定知识点{k}", f"y = {idx}x + {k}")
                for k in range(1, 5)
            ]
            return json.dumps(segs, ensure_ascii=False)

        with patch.object(audio_processing, "llm_complete", side_effect=_flaky_llm_complete):
            with self.assertLogs(audio_processing.logger, level="WARNING") as captured:
                storyboard = audio_processing._generate_storyboard(
                    subject="线性代数",
                    ppt_context="",
                    transcribed_text=long_transcript,
                    note_markdown="线性代数长课笔记",
                )

        expected_count = (len(chunks) - 1) * 4
        self.assertEqual(len(storyboard), expected_count)
        self.assertEqual([seg["segment_id"] for seg in storyboard], list(range(1, expected_count + 1)))
        self.assertTrue(
            any("第 2/" in line or "分块" in line for line in captured.output),
            f"失败分块必须记录告警日志，实际日志：{captured.output}",
        )

    def test_07_truncated_json_recovery_and_max_pages_ceiling(self) -> None:
        """⑦ 半截截断 JSON 数组可抢救已完整输出的分镜对象，超极端长度触发 36 页安全上限。"""
        seg1 = _make_segment(1, "特征值定义", "A*v = lambda*v")
        seg2 = _make_segment(2, "相似对角化条件", "P^-1*A*P = Lambda")
        broken_json = (
            "[\n"
            + json.dumps(seg1, ensure_ascii=False)
            + ",\n"
            + json.dumps(seg2, ensure_ascii=False)
            + ',\n{"segment_id": 3, "speech_intro": "这段输出被截断了还没写完'
        )
        recovered = audio_processing._extract_json_array(broken_json)
        self.assertEqual(len(recovered), 2)

        min_huge, max_huge = audio_processing.recommend_segment_range(90000)
        self.assertLessEqual(max_huge, 36)
        self.assertGreaterEqual(min_huge, 20)

        oversized_chunks = [
            audio_processing._normalize_storyboard(
                [_make_segment(i, f"块{c}知识点{i}", f"k_{c}_{i}={c*10+i}") for i in range(1, 11)],
                max_segments=12,
            )
            for c in range(1, 6)
        ]
        merged = audio_processing.merge_chunk_storyboards(oversized_chunks)
        self.assertLessEqual(len(merged), 36)
        self.assertEqual([seg["segment_id"] for seg in merged], list(range(1, len(merged) + 1)))

    def test_08_call_llm_long_notes_chunks_losslessly_and_short_notes_single_shot(self) -> None:
        """⑧ 笔记生成 _call_llm 短/中课单次直出，超长课分批无损拼接且单批异常不崩盘。"""
        short_calls: list[str] = []

        def _fake_short_llm(**kwargs: object) -> str:
            short_calls.append(str(kwargs.get("prompt") or ""))
            return "## 指针核心\n- 指针存内存地址"

        with patch.object(audio_processing, "llm_complete", side_effect=_fake_short_llm):
            short_note = audio_processing._call_llm(
                transcribed_text="两分钟讲解指针定义与取地址运算。" * 15,
                subject="C语言",
                ppt_context="",
            )
        self.assertEqual(len(short_calls), 1)
        self.assertIn("指针核心", short_note)

        long_transcript = _build_numbered_transcript(
            340,
            markers={5: "【笔记首段】矩阵秩的定义。", 335: "【笔记尾段】正交投影矩阵。"},
        )
        long_calls: list[str] = []

        def _fake_long_llm(**kwargs: object) -> str:
            prompt = str(kwargs.get("prompt") or "")
            long_calls.append(prompt)
            idx = len(long_calls)
            if idx == 2:
                raise RuntimeError("模拟第 2 批笔记生成失败")
            return f"## 第 {idx} 部分笔记\n- 涵盖内容：{prompt[-40:]}"

        with patch.object(audio_processing, "llm_complete", side_effect=_fake_long_llm):
            with self.assertLogs(audio_processing.logger, level="WARNING"):
                long_note = audio_processing._call_llm(
                    transcribed_text=long_transcript,
                    subject="线性代数",
                    ppt_context="",
                )

        self.assertGreaterEqual(len(long_calls), 3)
        self.assertIn("【笔记首段】矩阵秩的定义", long_calls[0])
        self.assertIn("【笔记尾段】正交投影矩阵", long_calls[-1])
        self.assertIn("第 1 部分笔记", long_note)
        self.assertIn(f"第 {len(long_calls)} 部分笔记", long_note)


if __name__ == "__main__":
    unittest.main()
