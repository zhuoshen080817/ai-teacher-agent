"""错题追踪记录与模拟考试试卷 ORM 模型。"""

from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class MistakeRecord(Base):
    """用户错题记录表：统一追踪随堂小测、模拟考试与变式练习中的错题。"""

    __tablename__ = "mistake_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    task_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    subject: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
        default="通用课程",
        server_default="通用课程",
        index=True,
    )
    question: Mapped[str] = mapped_column(Text, nullable=False)
    options_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    user_answer: Mapped[str] = mapped_column(
        Text, nullable=False, default="", server_default=""
    )
    correct_answer: Mapped[str] = mapped_column(
        Text, nullable=False, default="", server_default=""
    )
    error_analysis: Mapped[str] = mapped_column(
        Text, nullable=False, default="", server_default=""
    )
    source: Mapped[str] = mapped_column(
        String(32), nullable=False, default="exam", server_default="exam"
    )
    weight: Mapped[float] = mapped_column(
        Float, nullable=False, default=1.0, server_default="1.0", index=True
    )
    wrong_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    correct_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    difficulty: Mapped[str] = mapped_column(
        String(32), nullable=False, default="普通", server_default="普通"
    )
    is_hard: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    is_error_prone: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    knowledge_points_json: Mapped[str] = mapped_column(
        Text, nullable=False, default="[]", server_default="[]"
    )
    last_is_correct: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
        nullable=False,
        index=True,
    )


class Exam(Base):
    """模拟考试试卷表：存储 AI 组卷试题、作答记录与批改成绩。"""

    __tablename__ = "exams"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    exam_type: Mapped[str] = mapped_column(String(64), nullable=False)
    subject: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
        default="通用课程",
        server_default="通用课程",
        index=True,
    )
    task_ids: Mapped[str] = mapped_column(
        Text, nullable=False, default="[]", server_default="[]"
    )
    questions_json: Mapped[str] = mapped_column(Text, nullable=False)
    user_answers_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="ready",
        server_default="ready",
        index=True,
    )
    score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    correct_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=5, server_default="5"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
        nullable=False,
        index=True,
    )
    submitted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )


class RescuePack(Base):
    """薄弱点靶向急救包记录：持久化大模型生成的原理精讲与极易错题 Markdown。"""

    __tablename__ = "rescue_packs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    subject: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
        default="综合复习",
        server_default="综合复习",
        index=True,
    )
    weak_points_json: Mapped[str] = mapped_column(
        Text, nullable=False, default="[]", server_default="[]"
    )
    related_mistake_ids_json: Mapped[str] = mapped_column(
        Text, nullable=False, default="[]", server_default="[]"
    )
    markdown_content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        server_default=func.now(),
        nullable=False,
        index=True,
    )
