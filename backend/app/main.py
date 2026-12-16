"""FastAPI 应用入口（单端口同源托管前端构建产物与全部 /api/* 接口）。

启动方式（在 backend 目录下）：
    python -m uvicorn app.main:app --host 0.0.0.0 --port 8080
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import unquote

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError
from starlette.routing import Match, Route
from starlette.types import Scope

from app import models  # noqa: F401  确保模型已注册到 Base.metadata
from app.api import api_router
from app.config import settings
from app.core.auth import access_token_auth_middleware
from app.core.compression import SelectiveGZipMiddleware
from app.database import (
    Base,
    engine,
    ensure_mistake_record_columns,
    ensure_performance_indexes,
    ensure_task_columns,
)
from app.services.audio_processing import shutdown_asr_pool
from app.services.tts_service import (
    shutdown_tts_pool,
    warmup_tts_connection_async,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)

logger = logging.getLogger(__name__)


def _has_path_traversal(raw_path: str) -> bool:
    """检测原始或解码后的请求路径是否包含目录穿越特征。"""
    if not raw_path:
        return False
    candidates = [raw_path, unquote(raw_path), unquote(unquote(raw_path))]
    for candidate in candidates:
        if "\x00" in candidate or "\\" in candidate:
            return True
        segments = candidate.split("/")
        if any(seg == ".." for seg in segments):
            return True
    return False


def _resolve_safe_static_file(dist_root: Path, relative_path: str) -> Path | None:
    """在 dist_root 范围内安全解析真实静态文件，防止路径穿越。"""
    cleaned = relative_path.lstrip("/")
    if not cleaned or _has_path_traversal(cleaned):
        return None
    try:
        resolved_root = dist_root.resolve()
        candidate = (resolved_root / cleaned).resolve()
    except OSError:
        return None
    if not candidate.is_relative_to(resolved_root):
        return None
    if candidate.is_file():
        return candidate
    return None


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    Base.metadata.create_all(bind=engine)
    ensure_task_columns()
    ensure_mistake_record_columns()
    ensure_performance_indexes()
    warmup_tts_connection_async()
    dist_index = settings.FRONTEND_DIST_DIR / "index.html"
    if not dist_index.is_file():
        logger.warning(
            "未检测到前端构建产物（%s），当前仅提供 /api/* 接口；"
            "如需单端口托管前端，请在 frontend 目录执行 npm.cmd run build",
            dist_index,
        )
    try:
        yield
    finally:
        shutdown_tts_pool()
        shutdown_asr_pool()


app = FastAPI(title=settings.PROJECT_NAME, lifespan=lifespan)

# 中间件按 Starlette 洋葱模型逆序包裹（后注册者位于最外层）：
# 注册顺序（内 -> 外）：SelectiveGZipMiddleware -> access_token_auth_middleware -> reject_path_traversal_middleware -> CORSMiddleware
# 请求执行顺序（外 -> 内）：CORSMiddleware -> reject_path_traversal_middleware -> access_token_auth_middleware -> SelectiveGZipMiddleware -> 路由
app.add_middleware(SelectiveGZipMiddleware, minimum_size=500, compresslevel=6)
app.middleware("http")(access_token_auth_middleware)


@app.middleware("http")
async def reject_path_traversal_middleware(request: Request, call_next) -> Response:
    """在路由分发前拦截含目录穿越（.. / %2e%2e / 反斜杠）的原始请求路径。"""
    raw_path_bytes = request.scope.get("raw_path")
    raw_path_str = (
        raw_path_bytes.decode("latin-1", errors="ignore")
        if isinstance(raw_path_bytes, (bytes, bytearray))
        else request.url.path
    )
    if _has_path_traversal(raw_path_str) or _has_path_traversal(request.url.path):
        logger.warning("拦截非法路径穿越请求：%s", raw_path_str)
        return JSONResponse(
            status_code=403,
            content={"detail": "非法路径请求，已拒绝访问"},
        )
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(SQLAlchemyError)
async def handle_database_error(
    request: Request,
    exc: SQLAlchemyError,
) -> JSONResponse:
    logger.exception("数据库操作失败: %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500, content={"detail": "数据库操作失败，请稍后重试"}
    )


@app.exception_handler(Exception)
async def handle_unexpected_error(
    request: Request,
    exc: Exception,
) -> JSONResponse:
    logger.exception("未处理的服务异常: %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500, content={"detail": "服务内部错误，请稍后重试"}
    )


# 1. 先注册全部后端 API 路由
app.include_router(api_router, prefix=settings.API_PREFIX)


IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
NO_CACHE_CONTROL = "no-cache"
ICON_CACHE_CONTROL = "public, max-age=86400"
_NO_CACHE_STATIC_NAMES = frozenset(
    {"index.html", "sw.js", "manifest.json", "registersw.js"}
)
_ICON_STATIC_SUFFIXES = frozenset({".png", ".svg", ".ico"})


class _ImmutableAssetsStaticFiles(StaticFiles):
    """为 /assets 下带内容哈希的构建静态资源附加 1 年不可变强缓存头。"""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = IMMUTABLE_CACHE_CONTROL
        return response


def _cache_control_for_spa_static(file_path: Path) -> str | None:
    """按文件类型确定 SPA 根目录下静态文件的 Cache-Control 策略。"""
    lower_name = file_path.name.lower()
    if lower_name in _NO_CACHE_STATIC_NAMES:
        return NO_CACHE_CONTROL
    if lower_name.startswith("workbox-") and file_path.suffix.lower() == ".js":
        return IMMUTABLE_CACHE_CONTROL
    if file_path.suffix.lower() in _ICON_STATIC_SUFFIXES:
        return ICON_CACHE_CONTROL
    return None


class _NonApiSpaRoute(Route):
    """仅匹配非 /api/* 路径的 SPA 兜底路由。

    - 不存在的 /api/*（无论 GET/POST/PUT/DELETE）均不会进入本路由，由 FastAPI 原生返回 JSON 404；
    - 已存在的 /api/* 若方法错误仍保持标准 JSON 405 语义。
    """

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        path = str(scope.get("path", ""))
        api_prefix = settings.API_PREFIX.rstrip("/")
        if api_prefix and (path == api_prefix or path.startswith(f"{api_prefix}/")):
            return Match.NONE, {}
        return super().matches(scope)


def mount_frontend_spa(
    target_app: FastAPI,
    dist_dir: Path | None = None,
) -> None:
    """在全部 /api/* 路由注册完成后挂载前端 dist 静态资源与 SPA 兜底路由。"""
    dist_root = (dist_dir or settings.FRONTEND_DIST_DIR).resolve()
    assets_dir = dist_root / "assets"
    if assets_dir.is_dir():
        target_app.mount(
            "/assets",
            _ImmutableAssetsStaticFiles(directory=assets_dir),
            name="frontend-assets",
        )
    elif not (dist_root / "index.html").is_file():
        logger.warning(
            "前端静态目录暂不可用（%s），将延迟等待构建产物落盘，不阻断后端启动",
            dist_root,
        )

    def _serve_index_or_404() -> Response:
        index_file = dist_root / "index.html"
        if not index_file.is_file():
            return JSONResponse(
                status_code=404,
                content={"detail": "前端构建产物未就绪，请先执行前端 build"},
            )
        return FileResponse(
            index_file,
            media_type="text/html; charset=utf-8",
            headers={"Cache-Control": "no-cache"},
        )

    async def serve_spa_root(_request: Request) -> Response:
        return _serve_index_or_404()

    async def serve_spa_fallback(request: Request) -> Response:
        full_path = str(request.path_params.get("full_path", ""))
        normalized = full_path.lstrip("/")
        api_prefix = settings.API_PREFIX.strip("/")

        # 双重保险：任何 /api 或 /api/* 均显式返回 JSON 404，绝不回落 HTML
        if normalized == api_prefix or normalized.startswith(f"{api_prefix}/"):
            return JSONResponse(
                status_code=404,
                content={"detail": "Not Found"},
            )

        if _has_path_traversal(full_path):
            return JSONResponse(
                status_code=403,
                content={"detail": "非法路径请求，已拒绝访问"},
            )

        static_file = _resolve_safe_static_file(dist_root, normalized)
        if static_file is not None:
            cache_control = _cache_control_for_spa_static(static_file)
            headers = {"Cache-Control": cache_control} if cache_control else None
            return FileResponse(static_file, headers=headers)

        return _serve_index_or_404()

    target_app.router.routes.append(
        _NonApiSpaRoute(
            "/",
            endpoint=serve_spa_root,
            methods=["GET", "HEAD"],
            include_in_schema=False,
        )
    )
    target_app.router.routes.append(
        _NonApiSpaRoute(
            "/{full_path:path}",
            endpoint=serve_spa_fallback,
            methods=["GET", "HEAD"],
            include_in_schema=False,
        )
    )


# 2. 最后挂载前端静态资源与 SPA 兜底路由
mount_frontend_spa(app, settings.FRONTEND_DIST_DIR)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host=settings.HOST, port=settings.PORT)
