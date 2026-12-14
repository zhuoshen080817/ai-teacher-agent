# syntax=docker/dockerfile:1

# =============================================================================
# Stage 1: 前端构建（Node 22 LTS，满足 Vite 8 >=22.12.0 引擎要求）
# =============================================================================
FROM node:22-alpine AS frontend-builder

WORKDIR /app/frontend

# 先单独拷贝依赖清单最大化层缓存，避免改动源码反复重装 node_modules
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝前端源码并构建生产静态产物（输出 /app/frontend/dist）
COPY frontend/ ./
RUN npm run build


# =============================================================================
# Stage 2: Python 运行时（512 MB 免费容器防 OOM 精简镜像）
# =============================================================================
FROM python:3.11-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    ASR_MAX_WORKERS=2 \
    MAX_UPLOAD_MB=85 \
    FRONTEND_DIST_DIR=/app/frontend/dist

WORKDIR /app/backend

# 安装跨平台音频处理依赖（ffmpeg 含 ffprobe）与 HTTPS/PostgreSQL SSL 根证书
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# 先单独安装 Python 依赖以复用镜像层缓存
COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# 拷贝后端应用代码、根目录演示数据与 Stage 1 前端构建产物
COPY backend/ ./
COPY mock_data.json /app/mock_data.json
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

# 确保上传临时目录存在（云容器无持久磁盘，但仍需本地暂存分片与音频切片）
RUN mkdir -p /app/backend/app/uploads

EXPOSE 8080

# 锁死单 worker 守住 512 MB 内存红线，并动态监听 Render 注入的 $PORT
CMD ["sh", "-c", "python -m uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1"]
