"""应用配置与跨平台运行参数解析。

统一从环境变量读取，未设置时使用适合本地开发的默认值。
"""

from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path

from dotenv import load_dotenv

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _parse_int_env(name: str, default: int, *, minimum: int | None = None) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        value = default
    else:
        try:
            value = int(raw.strip())
        except ValueError:
            logger.warning("环境变量 %s=%r 不是有效整数，已回退默认值 %s", name, raw, default)
            value = default
    if minimum is not None:
        return max(minimum, value)
    return value


def _parse_cors_origins() -> list[str]:
    defaults = [
        "http://localhost:4000",
        "http://127.0.0.1:4000",
        "http://localhost:8080",
        "http://127.0.0.1:8080",
    ]
    extra_raw = os.getenv("CORS_ORIGINS", "").strip()
    if not extra_raw:
        return defaults
    extras = [item.strip().rstrip("/") for item in extra_raw.split(",") if item.strip()]
    return list(dict.fromkeys([*defaults, *extras]))


def default_sqlite_url(base_dir: Path = BASE_DIR) -> str:
    """返回本地默认 SQLite 连接串。"""
    return f"sqlite:///{(base_dir / 'app.db').as_posix()}"


def normalize_database_url(
    raw_url: str | None,
    *,
    base_dir: Path = BASE_DIR,
) -> str:
    """规范化数据库连接串。

    - 未配置或为空白时回退本地 SQLite；
    - 云端常见的 `postgres://` 与未指定驱动的 `postgresql://`（兼容大小写）统一规范为
      `postgresql+psycopg2://`，并 100% 原样保留 `?sslmode=require` 等全部查询参数；
    - 已显式指定驱动（如 `postgresql+psycopg2://`）或 SQLite 连接串原样保留。
    """
    cleaned = (raw_url or "").strip()
    if not cleaned:
        return default_sqlite_url(base_dir)
    lowered = cleaned.lower()
    if lowered.startswith("postgres://"):
        return "postgresql+psycopg2://" + cleaned[len("postgres://") :]
    if lowered.startswith("postgresql://"):
        return "postgresql+psycopg2://" + cleaned[len("postgresql://") :]
    return cleaned


def is_sqlite_url(database_url: str) -> bool:
    """判断连接串是否指向 SQLite。"""
    return database_url.strip().lower().startswith("sqlite")


def is_postgres_url(database_url: str) -> bool:
    """判断连接串是否指向 PostgreSQL。"""
    lowered = database_url.strip().lower()
    return lowered.startswith("postgresql") or lowered.startswith("postgres://")


def _is_usable_binary(path: Path, *, is_windows: bool) -> bool:
    if not path.is_file():
        return False
    if not is_windows:
        if path.suffix.lower() == ".exe":
            return False
        return os.access(path, os.X_OK)
    return True


def resolve_media_binary(
    binary_name: str,
    env_var: str,
    *,
    configured_path: str | None = None,
    base_dir: Path = BASE_DIR,
    is_windows: bool | None = None,
    sibling_of: str | None = None,
) -> str:
    """跨平台探测媒体工具（ffmpeg / ffprobe）可执行路径。

    探测优先级：
    1. 环境变量 `env_var`（或显式传入的 `configured_path`）；
    2. 项目内二进制目录（Windows 下 `backend/bin/<name>.exe`，POSIX 下可执行 `backend/bin/<name>`）；
    3. 若提供 `sibling_of`（如已定位的 ffmpeg），顺查同目录同名工具；
    4. 系统 PATH (`shutil.which(binary_name)`)。
    """
    windows = (os.name == "nt") if is_windows is None else is_windows
    exe_name = f"{binary_name}.exe" if windows else binary_name

    raw_override = os.getenv(env_var)
    override = (
        raw_override.strip()
        if raw_override is not None and raw_override.strip()
        else (configured_path or "").strip()
    )
    invalid_override = ""

    if override:
        override_path = Path(override).expanduser()
        if _is_usable_binary(override_path, is_windows=windows):
            return str(override_path.resolve())
        resolved_from_path = shutil.which(override)
        if resolved_from_path and _is_usable_binary(
            Path(resolved_from_path), is_windows=windows
        ):
            return resolved_from_path
        invalid_override = override
        logger.warning(
            "环境变量 %s=%r 指向的 %s 不可用，将回退自动探测",
            env_var,
            override,
            binary_name,
        )

    candidates = [
        base_dir / "bin" / exe_name,
        base_dir / "app" / "bin" / exe_name,
    ]
    if sibling_of:
        candidates.append(Path(sibling_of).resolve().parent / exe_name)

    for candidate in candidates:
        if _is_usable_binary(candidate, is_windows=windows):
            return str(candidate.resolve())

    in_path = shutil.which(binary_name)
    if in_path and _is_usable_binary(Path(in_path), is_windows=windows):
        return in_path

    hint = f"（当前 {env_var}={invalid_override!r} 无效）" if invalid_override else ""
    expected_local = base_dir / "bin" / exe_name
    raise RuntimeError(
        f"未找到可用的 {binary_name}{hint}。"
        f"请设置环境变量 {env_var}，或将 {exe_name} 放到 {expected_local}，"
        f"或在系统/容器中安装 {binary_name} 并加入 PATH。"
    )


def resolve_ffmpeg_path(
    *,
    base_dir: Path = BASE_DIR,
    is_windows: bool | None = None,
) -> str:
    """跨平台探测可用 ffmpeg 路径。"""
    return resolve_media_binary(
        "ffmpeg",
        "FFMPEG_PATH",
        configured_path=settings.FFMPEG_PATH,
        base_dir=base_dir,
        is_windows=is_windows,
    )


def resolve_ffprobe_path(
    *,
    base_dir: Path = BASE_DIR,
    is_windows: bool | None = None,
) -> str:
    """跨平台探测可用 ffprobe 路径。"""
    sibling: str | None = None
    try:
        sibling = resolve_ffmpeg_path(base_dir=base_dir, is_windows=is_windows)
    except RuntimeError:
        sibling = None
    return resolve_media_binary(
        "ffprobe",
        "FFPROBE_PATH",
        configured_path=settings.FFPROBE_PATH,
        base_dir=base_dir,
        is_windows=is_windows,
        sibling_of=sibling,
    )


class Settings:
    PROJECT_NAME: str = "课堂录音智能整理 Agent"
    API_PREFIX: str = "/api"
    BASE_DIR: Path = BASE_DIR

    # 服务监听配置（云容器通常通过 PORT 注入监听端口）
    HOST: str = os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0"
    PORT: int = _parse_int_env("PORT", 8080, minimum=1)

    # 前端构建产物目录（FastAPI 单端口同源托管）
    FRONTEND_DIST_DIR: Path = Path(
        os.getenv("FRONTEND_DIST_DIR", str(BASE_DIR.parent / "frontend" / "dist"))
    ).expanduser()

    # 上传音频的存储目录
    UPLOAD_DIR: Path = BASE_DIR / "app" / "uploads"
    # 单文件总大小上限（分片合并后），默认 1.5GB，可通过环境变量 MAX_UPLOAD_SIZE_MB 调整
    MAX_UPLOAD_SIZE: int = _parse_int_env("MAX_UPLOAD_SIZE_MB", 1536, minimum=1) * 1024 * 1024
    # 单次非分片直传请求上限，默认 85MB（安全低于 Render / Cloudflare 100MB 代理红线）
    MAX_UPLOAD_MB: int = _parse_int_env("MAX_UPLOAD_MB", 85, minimum=1)
    MAX_DIRECT_UPLOAD_SIZE: int = MAX_UPLOAD_MB * 1024 * 1024

    # 数据库连接串：未设置时回退本地 SQLite；配置 Postgres 时自动规范为 postgresql+psycopg2://
    DATABASE_URL: str = normalize_database_url(os.getenv("DATABASE_URL"), base_dir=BASE_DIR)

    # 媒体处理二进制显式路径（留空则跨平台自动探测）
    FFMPEG_PATH: str = os.getenv("FFMPEG_PATH", "").strip()
    FFPROBE_PATH: str = os.getenv("FFPROBE_PATH", "").strip()
    # ffmpeg 单次子进程超时上限（秒），默认 600 秒（10 分钟），最小 10 秒
    FFMPEG_TIMEOUT_SECONDS: int = _parse_int_env("FFMPEG_TIMEOUT_SECONDS", 600, minimum=10)
    # ffmpeg 编码线程数上限（0 表示沿用 ffmpeg 默认；512 MB / 0.1 CPU 容器可设为 1）
    FFMPEG_THREADS: int = _parse_int_env("FFMPEG_THREADS", 0, minimum=0)
    # 课堂录音 ffmpeg 轻量人声增强模式（off | light | denoise，非法值按 light 处理）
    AUDIO_ENHANCE_MODE: str = os.getenv("AUDIO_ENHANCE_MODE", "light").strip().lower()

    # 大模型路由与容错配置
    LLM_PROVIDER: str = os.getenv("LLM_PROVIDER", "gemini").strip().lower() or "gemini"
    GEMINI_MODEL: str = (
        os.getenv("GEMINI_MODEL", "gemini-4-hydrogen").strip()
        or "gemini-4-hydrogen"
    )
    DEEPSEEK_MODEL: str = (
        os.getenv("DEEPSEEK_MODEL", "deepseek-chat").strip() or "deepseek-chat"
    )
    DEEPSEEK_BASE_URL: str = (
        os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com").strip()
        or "https://api.deepseek.com"
    )
    VISION_PROVIDER: str = os.getenv("VISION_PROVIDER", "").strip().lower()
    LLM_FALLBACK_ENABLED: bool = os.getenv(
        "LLM_FALLBACK_ENABLED", "true"
    ).strip().lower() not in {"0", "false", "no", "off"}
    LLM_MAX_RETRIES: int = _parse_int_env("LLM_MAX_RETRIES", 3, minimum=1)
    LLM_TIMEOUT: float = float(os.getenv("LLM_TIMEOUT", "90"))
    LLM_STORYBOARD_TIMEOUT: float = float(
        os.getenv("LLM_STORYBOARD_TIMEOUT", "240")
    )
    # 实时交互极速路由配置（没听懂 / 错题反馈 / 举手打断等，确保 20s 内响应）
    FAST_LLM_PROVIDER: str = (
        os.getenv("FAST_LLM_PROVIDER", "auto").strip().lower() or "auto"
    )
    GEMINI_FAST_MODEL: str = os.getenv("GEMINI_FAST_MODEL", "").strip()
    FAST_LLM_TIMEOUT: float = float(os.getenv("FAST_LLM_TIMEOUT", "10"))
    FAST_LLM_COOLDOWN_SECONDS: float = float(
        os.getenv("FAST_LLM_COOLDOWN_SECONDS", "300")
    )

    # 长音频 ASR 并发分片池配置（本地默认 8 路；512 MB 云容器建议设为 1~2）
    ASR_MAX_WORKERS: int = _parse_int_env("ASR_MAX_WORKERS", 8, minimum=1)
    ASR_CHUNK_MAX_RETRIES: int = _parse_int_env("ASR_CHUNK_MAX_RETRIES", 2, minimum=1)

    # 允许跨域的 Origin（本地 Vite 固定 4000 端口与同源 8080 端口，彻底隔离 5173）
    CORS_ORIGINS: list[str] = _parse_cors_origins()

    # 可选公网访问口令：留空时本地免密直通；配置非空值时强制拦截全部受保护 /api/* 请求
    ACCESS_TOKEN: str = os.getenv("ACCESS_TOKEN", "").strip()

    @property
    def auth_enabled(self) -> bool:
        """是否启用访问口令门禁（ACCESS_TOKEN 非空时启用）。"""
        return bool((self.ACCESS_TOKEN or "").strip())


settings = Settings()
