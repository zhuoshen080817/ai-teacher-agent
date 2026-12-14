"""数据库连接与会话管理（兼容本地 SQLite 与云端 PostgreSQL）。"""

from __future__ import annotations

from collections.abc import Generator
from typing import Any

from sqlalchemy import create_engine, event, inspect
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import is_sqlite_url, normalize_database_url, settings

SQLITE_CONNECT_ARGS: dict[str, Any] = {
    "check_same_thread": False,
    "timeout": 15,
}

POSTGRES_ENGINE_OPTIONS: dict[str, Any] = {
    "pool_pre_ping": True,
    "pool_recycle": 300,
    "pool_size": 5,
    "max_overflow": 5,
}


def build_engine_kwargs(
    database_url: str | None = None,
) -> tuple[str, dict[str, Any]]:
    """按目标数据库方言构造安全的 SQLAlchemy create_engine 参数。"""
    normalized_url = normalize_database_url(database_url)
    if is_sqlite_url(normalized_url):
        return normalized_url, {"connect_args": dict(SQLITE_CONNECT_ARGS)}
    return normalized_url, dict(POSTGRES_ENGINE_OPTIONS)


def _configure_sqlite_pragma(dbapi_connection, _connection_record) -> None:
    """仅对 SQLite 连接启用 WAL 与 busy_timeout。"""
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=5000")
    finally:
        cursor.close()


def create_db_engine(database_url: str | None = None) -> Engine:
    """创建数据库引擎：SQLite 启用专属连接参数与 PRAGMA，PostgreSQL 仅启用连接池探活。"""
    normalized_url, engine_kwargs = build_engine_kwargs(database_url)
    db_engine = create_engine(normalized_url, **engine_kwargs)
    if is_sqlite_url(normalized_url):
        event.listen(db_engine, "connect", _configure_sqlite_pragma)
    return db_engine


engine = create_db_engine(settings.DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)


class Base(DeclarativeBase):
    """所有 ORM 模型的基类。"""


def get_db() -> Generator[Session, None, None]:
    """FastAPI 依赖：提供请求级数据库会话。"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _mistake_record_column_additions(dialect_name: str) -> dict[str, str]:
    """按数据库方言返回 mistake_records 表幂等补列的 DDL 类型定义。"""
    if dialect_name == "sqlite":
        return {
            "weight": "REAL NOT NULL DEFAULT 1.0",
            "wrong_count": "INTEGER NOT NULL DEFAULT 0",
            "correct_count": "INTEGER NOT NULL DEFAULT 0",
            "difficulty": "VARCHAR(32) NOT NULL DEFAULT '普通'",
            "is_hard": "INTEGER NOT NULL DEFAULT 0",
            "is_error_prone": "INTEGER NOT NULL DEFAULT 0",
            "knowledge_points_json": "TEXT NOT NULL DEFAULT '[]'",
            "last_is_correct": "INTEGER NOT NULL DEFAULT 0",
            "updated_at": "DATETIME",
        }
    return {
        "weight": "DOUBLE PRECISION NOT NULL DEFAULT 1.0",
        "wrong_count": "INTEGER NOT NULL DEFAULT 0",
        "correct_count": "INTEGER NOT NULL DEFAULT 0",
        "difficulty": "VARCHAR(32) NOT NULL DEFAULT '普通'",
        "is_hard": "BOOLEAN NOT NULL DEFAULT FALSE",
        "is_error_prone": "BOOLEAN NOT NULL DEFAULT FALSE",
        "knowledge_points_json": "TEXT NOT NULL DEFAULT '[]'",
        "last_is_correct": "BOOLEAN NOT NULL DEFAULT FALSE",
        "updated_at": "TIMESTAMP WITH TIME ZONE",
    }


def ensure_task_columns(target_engine: Engine | None = None) -> None:
    """为已存在的旧数据库幂等补齐 tasks 新增列（create_all 不会修改旧表）。"""
    active_engine = target_engine or engine
    inspector = inspect(active_engine)
    if "tasks" not in inspector.get_table_names():
        return

    existing = {column["name"] for column in inspector.get_columns("tasks")}
    additions = {
        "course_name": "VARCHAR(128)",
        "folder_id": "INTEGER",
        "favorites": "TEXT",
        "wrong_questions": "TEXT",
        "mindmap_data": "TEXT",
        "image_context": "TEXT",
        "transcribed_text": "TEXT",
        "asr_chunks": "TEXT",
    }

    with active_engine.begin() as connection:
        for name, column_type in additions.items():
            if name not in existing:
                connection.exec_driver_sql(
                    f"ALTER TABLE tasks ADD COLUMN {name} {column_type}"
                )


def ensure_mistake_record_columns(target_engine: Engine | None = None) -> None:
    """为已存在的 mistake_records 表幂等补齐多维权重与题型统计列，并初始化历史存量记录。"""
    active_engine = target_engine or engine
    inspector = inspect(active_engine)
    if "mistake_records" not in inspector.get_table_names():
        return

    existing = {
        column["name"] for column in inspector.get_columns("mistake_records")
    }
    additions = _mistake_record_column_additions(active_engine.dialect.name)

    with active_engine.begin() as connection:
        for name, column_type in additions.items():
            if name not in existing:
                connection.exec_driver_sql(
                    f"ALTER TABLE mistake_records ADD COLUMN {name} {column_type}"
                )
        connection.exec_driver_sql(
            "UPDATE mistake_records SET updated_at = created_at WHERE updated_at IS NULL"
        )

    # 幂等初始化历史存量错题（未统计过对错次数的旧记录默认视作错 1 次）
    import json

    from sqlalchemy import select

    from app.models.exam import MistakeRecord
    from app.services.weight_engine import (
        calculate_question_weight,
        infer_question_attributes,
    )

    session_factory = (
        SessionLocal
        if active_engine is engine
        else sessionmaker(bind=active_engine, autocommit=False, autoflush=False)
    )
    with session_factory() as db:
        legacy_records = db.scalars(
            select(MistakeRecord).where(
                MistakeRecord.wrong_count == 0,
                MistakeRecord.correct_count == 0,
                MistakeRecord.last_is_correct.is_(False),
            )
        ).all()
        if not legacy_records:
            return

        for rec in legacy_records:
            is_hard, is_error_prone, kps, diff = infer_question_attributes(
                question=rec.question or "",
                difficulty=rec.difficulty if rec.difficulty and rec.difficulty != "普通" else "",
                error_analysis=rec.error_analysis or "",
            )
            rec.wrong_count = 1
            rec.is_hard = bool(rec.is_hard) or is_hard
            rec.is_error_prone = bool(rec.is_error_prone) or is_error_prone
            rec.difficulty = diff
            rec.knowledge_points_json = json.dumps(kps, ensure_ascii=False)
            rec.weight = calculate_question_weight(
                is_hard=rec.is_hard,
                is_error_prone=rec.is_error_prone,
                wrong_count=rec.wrong_count,
                correct_count=rec.correct_count,
                knowledge_points_count=len(kps),
            )
        db.commit()
