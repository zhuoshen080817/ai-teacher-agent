"""错因聚类分析与薄弱点急救包接口。"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.services.weak_point_service import (
    analyze_weak_points,
    generate_rescue_pack,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["analysis"])


class RescuePackRequest(BaseModel):
    weak_points: list[str] | None = None
    subject: str | None = None


@router.get("/analysis/weak_points")
def get_weak_points_analysis(
    subject: str | None = Query(default=None),
    top_k: int = Query(default=3, ge=1, le=5),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """自研聚类算法统计出现频率最高的 Top 3 错因标签及最近急救包。"""
    return analyze_weak_points(db, subject=subject, top_k=top_k)


@router.post("/analysis/rescue_pack")
def create_rescue_pack(
    payload: RescuePackRequest | None = None,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """针对用户当前最核心的薄弱点，生成 Markdown 原理精讲与 3 道极易错题急救包。"""
    req = payload or RescuePackRequest()
    try:
        return generate_rescue_pack(
            db,
            weak_points=req.weak_points,
            subject=req.subject,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("生成薄弱点急救包失败")
        raise HTTPException(
            status_code=502,
            detail=f"生成薄弱点急救包失败：{exc}",
        ) from exc
