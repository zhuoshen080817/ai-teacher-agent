"""纯 ASGI 选择性 GZip 压缩中间件（物理跳过 SSE 与已压缩媒体）。"""

from __future__ import annotations

import gzip
import io
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# 已知 Content-Length 且不大于该阈值时采用精确缓冲压缩以输出准确 Content-Length；
# 更大响应或未知长度的非 SSE 流走纯流式 GzipFile 压缩，避免容器内存峰值。
_MAX_BUFFERED_COMPRESS_BYTES = 5 * 1024 * 1024

_SKIP_EXACT_MEDIA_TYPES = frozenset({"text/event-stream"})
_SKIP_MEDIA_PREFIXES = ("audio/", "video/", "image/")
_COMPRESSIBLE_IMAGE_TYPES = frozenset({"image/svg+xml"})


def _accepts_gzip(accept_encoding: str) -> bool:
    """判断客户端 Accept-Encoding 请求头是否明确接受 gzip（且权重 q > 0）。"""
    if not accept_encoding:
        return False
    for raw_item in accept_encoding.split(","):
        parts = [part.strip().lower() for part in raw_item.split(";") if part.strip()]
        if not parts:
            continue
        encoding = parts[0]
        if encoding != "gzip":
            continue
        q_value = 1.0
        for param in parts[1:]:
            if param.startswith("q="):
                try:
                    q_value = float(param[2:].strip())
                except ValueError:
                    q_value = 0.0
        if q_value > 0.0:
            return True
    return False


def _is_skipped_media_type(content_type: str) -> bool:
    """判断响应 Content-Type 是否必须物理跳过压缩。"""
    if not content_type:
        return False
    media_type = content_type.split(";", 1)[0].strip().lower()
    if media_type in _SKIP_EXACT_MEDIA_TYPES:
        return True
    if media_type in _COMPRESSIBLE_IMAGE_TYPES:
        return False
    return media_type.startswith(_SKIP_MEDIA_PREFIXES)


class SelectiveGZipMiddleware:
    """对文本/JSON/JS/CSS/SVG 执行 GZip 压缩，对 SSE 及音视频图片物理零缓冲直通。"""

    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int = 500,
        compresslevel: int = 6,
    ) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = str(scope.get("method", "GET")).upper()
        if method == "HEAD":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path", ""))
        if path.rstrip("/").endswith("/stream"):
            await self.app(scope, receive, send)
            return

        req_headers = Headers(scope=scope)
        accept = req_headers.get("accept", "").lower()
        if "text/event-stream" in accept:
            await self.app(scope, receive, send)
            return

        if not _accepts_gzip(req_headers.get("accept-encoding", "")):
            await self.app(scope, receive, send)
            return

        responder = _SelectiveGZipResponder(
            self.app,
            minimum_size=self.minimum_size,
            compresslevel=self.compresslevel,
        )
        await responder(scope, receive, send)


class _SelectiveGZipResponder:
    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int,
        compresslevel: int,
    ) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

        self.send: Send | None = None
        self.initial_message: Message | None = None
        self.passthrough = False
        self.started = False

        # 用于已知长度且 <= 5MB 的响应：收集多块体以输出准确 Content-Length
        self.known_length: int | None = None
        self.body_buffer: bytearray | None = None

        # 用于未知长度或超大响应：纯流式逐块压缩
        self.stream_buffer: io.BytesIO | None = None
        self.gzip_file: gzip.GzipFile | None = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        self.send = send
        try:
            await self.app(scope, receive, self.send_with_gzip)
        finally:
            if self.gzip_file is not None:
                try:
                    self.gzip_file.close()
                except Exception:
                    pass
                self.gzip_file = None
            if self.stream_buffer is not None:
                self.stream_buffer.close()
                self.stream_buffer = None

    async def send_with_gzip(self, message: Message) -> None:
        assert self.send is not None
        msg_type = message["type"]

        if self.passthrough:
            await self.send(message)
            return

        if msg_type == "http.response.start":
            status = int(message.get("status", 200))
            headers = Headers(raw=message.get("headers", []))

            if (
                status < 200
                or status in (204, 304)
                or "content-encoding" in headers
                or _is_skipped_media_type(headers.get("content-type", ""))
            ):
                self.passthrough = True
                self.started = True
                await self.send(message)
                return

            raw_length = headers.get("content-length")
            if raw_length is not None:
                try:
                    parsed_length = int(raw_length)
                except ValueError:
                    parsed_length = None
                else:
                    if parsed_length < self.minimum_size:
                        self.passthrough = True
                        self.started = True
                        await self.send(message)
                        return
                    self.known_length = parsed_length

            self.initial_message = message
            return

        if msg_type != "http.response.body":
            await self.send(message)
            return

        body = message.get("body", b"")
        more_body = bool(message.get("more_body", False))

        # 场景 1：单块完成响应（如 JSONResponse / HTMLResponse / 小文件）
        if not self.started and self.body_buffer is None and not more_body:
            assert self.initial_message is not None
            self.started = True
            if len(body) < self.minimum_size:
                await self.send(self.initial_message)
                await self.send(message)
                return

            compressed = gzip.compress(body, compresslevel=self.compresslevel)
            headers = MutableHeaders(raw=self.initial_message["headers"])
            headers["Content-Encoding"] = "gzip"
            headers["Content-Length"] = str(len(compressed))
            headers.add_vary_header("Accept-Encoding")
            await self.send(self.initial_message)
            await self.send(
                {
                    "type": "http.response.body",
                    "body": compressed,
                    "more_body": False,
                }
            )
            return

        # 场景 2：已知总长度且 <= 5MB 的分块响应（如 FileResponse / StaticFiles）
        if (
            not self.started
            and self.known_length is not None
            and self.known_length <= _MAX_BUFFERED_COMPRESS_BYTES
        ):
            if self.body_buffer is None:
                self.body_buffer = bytearray()
            self.body_buffer.extend(body)
            if more_body:
                return

            assert self.initial_message is not None
            self.started = True
            full_body = bytes(self.body_buffer)
            self.body_buffer = None

            if len(full_body) < self.minimum_size:
                await self.send(self.initial_message)
                await self.send(
                    {
                        "type": "http.response.body",
                        "body": full_body,
                        "more_body": False,
                    }
                )
                return

            compressed = gzip.compress(full_body, compresslevel=self.compresslevel)
            headers = MutableHeaders(raw=self.initial_message["headers"])
            headers["Content-Encoding"] = "gzip"
            headers["Content-Length"] = str(len(compressed))
            headers.add_vary_header("Accept-Encoding")
            await self.send(self.initial_message)
            await self.send(
                {
                    "type": "http.response.body",
                    "body": compressed,
                    "more_body": False,
                }
            )
            return

        # 场景 3：未知长度或超大非 SSE 流式响应，逐块流式压缩
        if not self.started:
            assert self.initial_message is not None
            self.started = True
            headers = MutableHeaders(raw=self.initial_message["headers"])
            headers["Content-Encoding"] = "gzip"
            headers.add_vary_header("Accept-Encoding")
            if "content-length" in headers:
                del headers["content-length"]

            self.stream_buffer = io.BytesIO()
            self.gzip_file = gzip.GzipFile(
                mode="wb",
                fileobj=self.stream_buffer,
                compresslevel=self.compresslevel,
            )
            await self.send(self.initial_message)

        assert self.gzip_file is not None and self.stream_buffer is not None
        if body:
            self.gzip_file.write(body)
        if not more_body:
            self.gzip_file.close()
            self.gzip_file = None
        else:
            self.gzip_file.flush()

        chunk = self.stream_buffer.getvalue()
        self.stream_buffer.seek(0)
        self.stream_buffer.truncate()
        await self.send(
            {
                "type": "http.response.body",
                "body": chunk,
                "more_body": more_body,
            }
        )
