"""应用配置。

统一从环境变量读取，未设置时使用适合本地开发的默认值。
"""

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


class Settings:
    PROJECT_NAME: str = "课堂录音智能整理 Agent"
    API_PREFIX: str = "/api"
    BASE_DIR: Path = BASE_DIR

    # 上传音频的存储目录
    UPLOAD_DIR: Path = BASE_DIR / "app" / "uploads"
    # 单文件上限，默认 1.5GB，可通过环境变量 MAX_UPLOAD_SIZE_MB 调整
    MAX_UPLOAD_SIZE: int = int(os.getenv("MAX_UPLOAD_SIZE_MB", "1536")) * 1024 * 1024

    # SQLite 数据库文件位于 backend 目录下
    DATABASE_URL: str = os.getenv(
        "DATABASE_URL",
        f"sqlite:///{(BASE_DIR / 'app.db').as_posix()}",
    )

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
    LLM_MAX_RETRIES: int = max(1, int(os.getenv("LLM_MAX_RETRIES", "3")))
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

    # 长音频 ASR 并发分片池配置（默认 8 路并发，每片失败自动重试）
    ASR_MAX_WORKERS: int = max(1, int(os.getenv("ASR_MAX_WORKERS", "8")))
    ASR_CHUNK_MAX_RETRIES: int = max(
        1, int(os.getenv("ASR_CHUNK_MAX_RETRIES", "2"))
    )

    # 前端 Vite 开发服务器允许跨域的 Origin（兼容 4000 与 5173 端口）
    CORS_ORIGINS: list[str] = [
        "http://localhost:4000",
        "http://127.0.0.1:4000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]


settings = Settings()
