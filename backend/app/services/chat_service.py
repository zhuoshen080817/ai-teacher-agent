"""左侧智能助手与直播间答疑的大模型对话服务。"""

import json
import random
from collections.abc import Iterator

from app.services.llm_service import llm_complete, llm_stream
from app.services.persona import COMPANION_PROFILE, TEACHER_PERSONA

# 兜底只在模型调用失败时使用，正常情况全部由大模型现场生成
CUE_FALLBACKS = {
    "interrupt": [
        "同学，怎么啦？李老师在这儿呢。",
        "哎，先停一下，有什么想说的？",
        "怎么啦？来，慢慢说，李老师听着。",
        "是不是哪儿卡住了？跟李老师说说。",
        "举手啦，那咱们先聊聊你的事。",
    ],
    "resume": [
        "要继续刚才的内容吗？",
        "那咱们接着刚才的往下讲？",
        "准备好继续了吗？",
        "要不要回到刚才那块硬骨头？",
        "歇好了咱们就接着来，行吗？",
    ],
}


def _complete(
    system_prompt: str,
    user_parts: list[str],
    temperature: float,
    max_tokens: int | None = None,
    expect_json: bool = False,
    fast: bool = True,
) -> str:
    return llm_complete(
        prompt="\n\n".join(user_parts),
        system_prompt=system_prompt,
        temperature=temperature,
        max_tokens=max_tokens,
        expect_json=expect_json,
        json_root="object",
        scene="chat",
        fast=fast,
    )


def chat_with_context(
    message: str,
    subject: str = "通用课程",
    note_context: str | None = None,
) -> str:
    system_prompt = (
        f"{TEACHER_PERSONA}\n\n"
        f"现在你在课后答疑区和学生复习 {subject} 的课堂内容。"
        "回答要准确、有温度，像面对面聊天一样自然；必要时可以用 Markdown 排版，"
        "但开场白要根据问题本身现场组织，不要使用固定套话。\n"
        "特别注意：如果学生问的是基础概念、定义，或者明显理解偏了，"
        "先温和地点出小误区再解释，不要无脑夸奖；"
        "只有当问题确实有深度、问到难点时，才可以真诚地肯定。"
        "如果提供了当前复习笔记，请优先基于笔记回答；"
        "笔记中没有的信息不要编造，可以明确说明。"
    )

    user_parts: list[str] = []
    if note_context and note_context.strip():
        user_parts.append(f"## 当前复习笔记\n{note_context.strip()}")
    user_parts.append(f"## 用户问题\n{message.strip()}")

    return _complete(system_prompt, user_parts, temperature=0.85)


COMPANION_ESCALATE_HINTS = (
    "没听懂",
    "不明白",
    "不懂",
    "再讲",
    "重新讲",
    "换个说法",
    "讲慢",
    "没跟上",
    "绕晕",
    "卡住",
    "再来一遍",
)

COMPANION_DEEP_HINTS = (
    "为什么",
    "原理",
    "证明",
    "边界",
    "底层",
    "本质",
    "区别",
    "联系",
    "什么时候用",
    "会不会",
    "易错",
    "坑",
)


def _format_history(history: list[dict[str, str]] | None) -> str:
    """把最近的几轮对话压缩成文本，帮助伴读保持上下文。"""
    if not history:
        return ""

    lines: list[str] = []
    for item in history[-8:]:
        sender = str(item.get("sender") or "").strip()
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        label = {
            "student": "学生",
            "companion": "伴读",
            "teacher": "主讲李老师",
            "system": "系统",
        }.get(sender, "学生")
        lines.append(f"{label}：{content[:300]}")
    return "\n".join(lines)


def _companion_fallback(
    message: str,
    raw: str,
    escalate_enabled: bool,
) -> dict[str, str]:
    """模型没按 JSON 输出时，用关键词做一次保守判断。"""
    text = message.strip()
    explicit = any(hint in text for hint in COMPANION_ESCALATE_HINTS)
    deep = any(hint in text for hint in COMPANION_DEEP_HINTS)
    if escalate_enabled and (explicit or deep):
        return {
            "action": "escalate",
            "reply": "这个地方确实有点绕，我替你把问题举手递给李老师，"
            "让他换一页板书给你讲透。",
            "focus": text[:80] or "学生刚才卡住的知识点",
            "reason": "关键词回退：判断为需要重新讲解",
        }

    reply = raw.strip()
    if not reply:
        reply = "我先用自己的话帮你理一下，你再看看是不是这个意思。"
    return {
        "action": "answer",
        "reply": reply[:600],
        "focus": "",
        "reason": "关键词回退：伴读直接回答",
    }


def companion_chat(
    message: str,
    subject: str = "通用课程",
    note_context: str | None = None,
    lecture_context: str | None = None,
    history: list[dict[str, str]] | None = None,
    escalate_enabled: bool = True,
) -> dict[str, str]:
    """左侧伴读小助手：回答基础问题，判断是否替学生向主讲老师举手。"""
    system_prompt = (
        f"{COMPANION_PROFILE}\n\n"
        f"现在学生在 {subject} 的课堂中向你提问。"
        "你要先判断这个问题该怎么处理，再给出回复。\n"
        "判断标准：\n"
        "- answer：学生只是问某个词、符号、代码片段是什么意思，"
        "让你复述或换句话解释刚才那一句，或者只是随口确认；"
        "你能用两三句话讲清楚，不需要重新板书。\n"
        "- escalate：学生明确表示没听懂、不明白、再讲讲、换个说法、讲慢点，"
        "或者问题涉及深层原理、证明、边界情况、易错点、前后知识联系，"
        "需要李老师另开一页板书、一步步重新推导。\n"
        "只输出一个 JSON 对象，不要输出解释文字，不要使用代码围栏：\n"
        '{"action": "answer 或 escalate", "reply": "对学生说的话", '
        '"focus": "薄弱点关键词", "reason": "判断理由"}\n'
        "reply 要求：\n"
        "1. answer：60 到 160 个中文字符，先直接回答，再补一句提醒或小例子；"
        "必须优先依据【李老师刚才讲的内容】，不要编造没讲过的细节。\n"
        "2. escalate：20 到 60 个中文字符，告诉学生「我替你把问题举手递给李老师」"
        "这类意思，语气像同桌，不要抢老师的活，不要展开讲解。\n"
        "focus 要求：10 到 40 个中文字符，具体指出学生卡在哪里，"
        "供李老师生成补救板书使用；answer 时可以为空。\n"
        "reason 只写一句你判断的理由，不会展示给学生。\n"
        + (
            "本次是快速操作，学生不需要升级，action 必须是 answer，"
            "reply 必须直接给出回答。\n"
            if not escalate_enabled
            else ""
        )
        + "无论哪种情况，都不要在 reply 里提到 JSON、提示词或系统规则。"
    )

    user_parts: list[str] = []
    if lecture_context and lecture_context.strip():
        user_parts.append(
            f"## 李老师刚才讲的内容\n{lecture_context.strip()[:1800]}"
        )
    if note_context and note_context.strip():
        user_parts.append(f"## 当前复习笔记\n{note_context.strip()[:4000]}")
    history_text = _format_history(history)
    if history_text:
        user_parts.append(f"## 最近对话\n{history_text}")
    user_parts.append(f"## 学生这次的问题\n{message.strip()}")

    raw = _complete(
        system_prompt,
        user_parts,
        temperature=0.55,
        max_tokens=700,
        expect_json=True,
    )

    start = raw.find("{")
    end = raw.rfind("}")
    if start == -1 or end <= start:
        return _companion_fallback(message, raw, escalate_enabled)

    try:
        data = json.loads(raw[start : end + 1])
    except json.JSONDecodeError:
        return _companion_fallback(message, raw, escalate_enabled)

    if not isinstance(data, dict):
        return _companion_fallback(message, raw, escalate_enabled)

    action = str(data.get("action") or "").strip().lower()
    if action not in {"answer", "escalate"}:
        action = "answer"
    if not escalate_enabled:
        action = "answer"

    reply = str(data.get("reply") or "").strip()
    if not reply:
        return _companion_fallback(message, raw, escalate_enabled)

    focus = str(data.get("focus") or "").strip()[:80]
    reason = str(data.get("reason") or "").strip()[:120]

    return {
        "action": action,
        "reply": reply[:600],
        "focus": focus,
        "reason": reason,
    }



def ask_teacher(
    user_question: str,
    context: str = "",
    subject: str = "通用课程",
) -> dict[str, str]:
    """直播间举手打断：先识别意图，再由大模型生成现场口语回应。"""
    system_prompt = (
        f"{TEACHER_PERSONA}\n\n"
        f"你正在 1v1 直播讲授 {subject}，学生刚刚举手打断了你。"
        "请先判断他的意图，再给出回应。\n"
        "意图只有四种：\n"
        "- pause：学生要离开、休息、等你、稍后再继续，"
        "例如「我要去上厕所」「等我一下」「先停一下」；\n"
        "- slow_down：学生希望你放慢语速或讲细一点；\n"
        "- speed_up：学生希望你讲快一点、恢复正常语速；\n"
        "- question：学生在问与课程内容有关的问题。\n"
        "只输出一个 JSON 对象，不要使用代码围栏，格式如下：\n"
        '{"intent": "pause 或 slow_down 或 speed_up 或 question", "answer": "你的回应"}\n'
        "回答要求：\n"
        "1. pause：用你自己的话回应，20 到 50 个字，可以幽默一点，"
        "比如让他快去快回、你正好喝口水，并明确你会在原地等他，"
        "准备好随时继续；不要只说「好的」；\n"
        "2. slow_down / speed_up：用你自己的话答应他，20 到 50 个字，"
        "slow_down 要安抚他别急、你会跟着他的节奏讲，"
        "speed_up 要表示明白、会把节奏提起来；\n"
        "3. question：先判断问题类型，再决定开场反应：\n"
        "   · 如果问的是基础概念、定义，或者明显理解偏了："
        "先用轻松的语气点出小误区，例如「哈哈，这里可能有个小误区，"
        "其实不是这样的哦，咱们换个角度想」，再温和纠正；"
        "严禁说「问到了关键点」「这个问题很有深度」；\n"
        "   · 如果确实问到难点、易错点或深层原因：才可以真诚肯定，"
        "例如「这个问题很有深度」「哎，你问到了核心痛点」；\n"
        "   · 无论哪种，开场反应都必须结合问题内容，句式每次不同，"
        "严禁无脑夸奖，也严禁对所有问题都用同一句开场白；"
        "然后只讲 2 到 3 句话给出结论或类比，"
        "必须优先依据【你刚才正在讲的内容】；"
        "问题超出当前内容时，用一句话说明稍后展开；\n"
        "4. 四种意图的回答都必须像真人现场说话，不要 Markdown、"
        "代码块、列表符号、括号注释或表情。"
    )

    user_parts: list[str] = []
    if context.strip():
        user_parts.append(f"## 你刚才正在讲的内容\n{context.strip()}")
    user_parts.append(f"## 学生说的话\n{user_question.strip()}")

    raw = _complete(
        system_prompt,
        user_parts,
        temperature=0.9,
        expect_json=True,
    )

    intent = "question"
    answer = raw

    start = raw.find("{")
    end = raw.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
        except json.JSONDecodeError:
            data = None

        if isinstance(data, dict):
            raw_intent = str(data.get("intent") or "").strip().lower()
            if raw_intent in {"pause", "slow_down", "speed_up", "question"}:
                intent = raw_intent
            candidate = str(data.get("answer") or "").strip()
            if candidate:
                answer = candidate

    return {"intent": intent, "answer": answer}


def _build_explain_again_prompt(
    board_content: str,
    step_speech: str,
    subject: str = "通用课程",
) -> tuple[str, list[str]]:
    system_prompt = (
        f"{TEACHER_PERSONA}\n\n"
        f"你正在 1v1 直播讲授 {subject}。学生刚刚说没听懂这一步。\n"
        "【极速极简重讲要求】\n"
        "1. 总字数严格控制在 60 到 100 个汉字以内，绝不啰嗦！\n"
        "2. 开头一句轻松揽责（每次换说法），立刻给 1 个最直白的生活大白话类比，2 到 3 句讲透核心。\n"
        "3. 纯口语，禁止 Markdown、代码符号、括号注释和表情。"
    )
    user_parts: list[str] = []
    if board_content.strip():
        user_parts.append(f"## 当前板书\n{board_content.strip()[:800]}")
    if step_speech.strip():
        user_parts.append(f"## 刚才的讲法（换种大白话）\n{step_speech.strip()[:500]}")
    user_parts.append("## 学生反馈\n没听懂，请用100字以内大白话快速再讲一遍。")
    return system_prompt, user_parts


def explain_again(
    board_content: str,
    step_speech: str,
    subject: str = "通用课程",
) -> str:
    """学生点「没听懂」时，100字以内大白话极速重讲。"""
    system_prompt, user_parts = _build_explain_again_prompt(
        board_content, step_speech, subject
    )
    return _complete(
        system_prompt,
        user_parts,
        temperature=0.85,
        max_tokens=160,
        fast=True,
    )


def stream_explain_again(
    board_content: str,
    step_speech: str,
    subject: str = "通用课程",
) -> Iterator[str]:
    """流式输出 100 字以内极简重讲，供前端实时蹦字与首句跟播 TTS。"""
    system_prompt, user_parts = _build_explain_again_prompt(
        board_content, step_speech, subject
    )
    yield from llm_stream(
        prompt="\n\n".join(user_parts),
        system_prompt=system_prompt,
        temperature=0.85,
        max_tokens=160,
        scene="explain_again_stream",
        fast=True,
    )


QUIZ_KIND_LABELS = {
    "correct": "答对了",
    "wrong": "答错了",
    "guess": "蒙对了",
}


def _build_quiz_feedback_prompt(
    question: str,
    options: list[str],
    correct_answer: str,
    chosen_answer: str,
    kind: str,
    subject: str = "通用课程",
    retry_count: int = 0,
    previous_explanation: str = "",
) -> tuple[str, list[str]]:
    option_lines = "\n".join(
        f"{chr(65 + index)}. {option}" for index, option in enumerate(options)
    )
    kind_label = QUIZ_KIND_LABELS.get(kind, "答对了")

    if kind == "correct":
        system_prompt = (
            f"{TEACHER_PERSONA}\n\n"
            f"你正在 1v1 直播讲授 {subject}，学生刚答对了随堂小测。\n"
            "【硬性要求】\n"
            "- 如果用户答对，只需用一句极其简短的话（不超过 15 个字）表示肯定，"
            "如“漂亮！就是这个思路。”、“完全正确，咱们继续。”\n"
            "- 严禁长篇大论地夸奖，严禁复述题目或展开解析。\n"
            "- 只输出这一句纯口语，禁止 Markdown、括号或表情。"
        )
        user_parts = [
            f"## 题目\n{question.strip()[:180]}",
            f"## 正确答案\n{correct_answer}",
            "## 答题情况\n答对了（请用不超过15个字简短肯定并准备继续）",
        ]
        return system_prompt, user_parts

    if kind == "wrong" and retry_count >= 1:
        system_prompt = (
            f"{TEACHER_PERSONA}\n\n"
            f"你正在 1v1 直播讲授 {subject}。学生刚才选错了随堂小测，"
            "听完第一遍点拨后表示「还是不懂」，需要你换一种更基础的讲法。\n"
            "【挽回重讲硬性要求】\n"
            "1. 用更基础、零门槛的大白话，彻底换一个全新的生活化比喻（绝不重复上一遍的比喻或说法）。\n"
            "2. 用 3 到 4 句话讲透两点：为什么刚才选的选项不对、正确答案到底好在哪里。\n"
            "3. 总字数控制在 80 到 130 个汉字以内，温柔耐心绝不责备。\n"
            "4. 纯口语输出，禁止 Markdown、列表符号、括号注释或表情。"
        )
        user_parts = [
            f"## 题目\n{question.strip()[:260]}",
            f"## 选项\n{option_lines}",
            f"## 正确答案\n{correct_answer}",
            f"## 学生刚才错选\n{chosen_answer or '未作答'}",
        ]
        if previous_explanation.strip():
            user_parts.append(
                f"## 上一遍学生仍未听懂的讲法（请彻底换个更基础的比喻）\n"
                f"{previous_explanation.strip()[:300]}"
            )
        user_parts.append(
            "## 学生反馈\n还是不懂，请用更基础的大白话换个生活比喻再讲一遍。"
        )
        return system_prompt, user_parts

    system_prompt = (
        f"{TEACHER_PERSONA}\n\n"
        f"你正在 1v1 直播讲授 {subject}，学生刚答完随堂小测。"
        "请用最直白的大白话给出极速口语反馈，只输出这段话本身。\n"
        "【硬性要求】\n"
        "- 总字数严格控制在 50 到 90 个汉字以内，最多 2 到 3 句话！\n"
        "- 答错：一句轻松安慰（绝不责备），直接一句话大白话点破错因和正确思路；\n"
        "- 蒙对：幽默调侃一句，一句话补讲核心原因；\n"
        "- 纯口语，禁止 Markdown、列表符号、括号注释或表情。"
    )

    user_parts = [
        f"## 题目\n{question.strip()[:260]}",
        f"## 选项\n{option_lines}",
        f"## 正确答案\n{correct_answer}",
        f"## 学生的选择\n{chosen_answer or '未作答'}",
        f"## 答题情况\n{kind_label}",
    ]
    return system_prompt, user_parts


def quiz_feedback(
    question: str,
    options: list[str],
    correct_answer: str,
    chosen_answer: str,
    kind: str,
    subject: str = "通用课程",
    retry_count: int = 0,
    previous_explanation: str = "",
) -> str:
    """随堂小测的极速现场反馈（答对<=15字，答错支持二次换比喻基础重讲）。"""
    system_prompt, user_parts = _build_quiz_feedback_prompt(
        question,
        options,
        correct_answer,
        chosen_answer,
        kind,
        subject,
        retry_count=retry_count,
        previous_explanation=previous_explanation,
    )
    return _complete(
        system_prompt,
        user_parts,
        temperature=0.9 if retry_count >= 1 else 0.85,
        max_tokens=240 if retry_count >= 1 else 160,
        fast=True,
    )


def stream_quiz_feedback(
    question: str,
    options: list[str],
    correct_answer: str,
    chosen_answer: str,
    kind: str,
    subject: str = "通用课程",
    retry_count: int = 0,
    previous_explanation: str = "",
) -> Iterator[str]:
    """流式输出随堂小测极速反馈，实现秒级首字与逐句 TTS。"""
    system_prompt, user_parts = _build_quiz_feedback_prompt(
        question,
        options,
        correct_answer,
        chosen_answer,
        kind,
        subject,
        retry_count=retry_count,
        previous_explanation=previous_explanation,
    )
    yield from llm_stream(
        prompt="\n\n".join(user_parts),
        system_prompt=system_prompt,
        temperature=0.9 if retry_count >= 1 else 0.85,
        max_tokens=240 if retry_count >= 1 else 160,
        scene="quiz_feedback_stream",
        fast=True,
    )


def teacher_cue(
    event: str,
    context: str = "",
    subject: str = "通用课程",
) -> str:
    """生成直播间现场串场语，例如「同学，怎么啦？」「要继续吗？」。"""
    if event == "interrupt":
        scene = (
            "学生刚刚举手打断，你要用一句自然、亲切的话问他怎么了，"
            "可以带一点幽默，15 到 40 个字，每次说法都必须不同。"
        )
    else:
        scene = (
            "你刚回答完学生的问题，要用一句自然的问话确认他要不要继续刚才的内容，"
            "15 到 40 个字，可以换着花样说，每次都必须不同。"
        )

    system_prompt = (
        f"{TEACHER_PERSONA}\n\n"
        f"你正在 1v1 直播讲授 {subject}。{scene}"
        "只输出这句话本身，不要解释，不要引号。"
    )

    user_parts: list[str] = []
    if context.strip():
        user_parts.append(f"## 你刚才正在讲的内容\n{context.strip()[:600]}")
    user_parts.append("## 任务\n请生成这一句现场串场语。")

    try:
        text = _complete(system_prompt, user_parts, temperature=1.15, max_tokens=120)
        text = text.strip().strip("「」\"'“”")
        if text:
            return text
    except Exception:  # noqa: BLE001 串场语失败不能让打断流程中断
        pass

    return random.choice(CUE_FALLBACKS.get(event, CUE_FALLBACKS["resume"]))
