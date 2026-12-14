"""收藏分类文件夹 ORM 模型。"""

from datetime import datetime, timezone

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class Folder(Base):
    """收藏夹大类文件夹表（如“高数”、“C语言”、“期末突击”）。"""

    __tablename__ = "folders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True
    )
    icon: Mapped[str] = mapped_column(
        String(32), nullable=False, default="folder", server_default="folder"
    )
    description: Mapped[str] = mapped_column(
        String(255), nullable=False, default="", server_default=""
    )
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0", index=True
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
    )
