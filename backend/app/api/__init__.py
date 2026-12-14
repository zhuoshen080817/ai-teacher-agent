"""API 路由汇总。"""

from fastapi import APIRouter

from app.api.routes import (
    analysis,
    auth,
    chat,
    exam,
    favorites,
    folders,
    health,
    task,
    tts,
    upload,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(upload.router)
api_router.include_router(task.router)
api_router.include_router(favorites.router)
api_router.include_router(folders.router)
api_router.include_router(exam.router)
api_router.include_router(analysis.router)
api_router.include_router(chat.router)
api_router.include_router(tts.router)
