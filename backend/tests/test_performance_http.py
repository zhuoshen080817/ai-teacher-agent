"""HTTP 性能层离线单测：安全 GZip（物理跳过 SSE）与不可变静态强缓存策略。

全程使用本地临时静态目录、独立测试路由与静态 mock_task，0 真实外部 API 调用。
"""

from __future__ import annotations

import asyncio
import gzip
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, main  # noqa: E402
from app.core.compression import SelectiveGZipMiddleware  # noqa: E402


async def _run_raw_asgi_request(
    asgi_app,
    path: str,
    *,
    headers: list[tuple[bytes, bytes]] | None = None,
    method: str = "GET",
) -> tuple[int, dict[str, str], list[bytes]]:
    """直接以 ASGI 协议驱动应用，保留未解压的真实响应字节与分块序列。"""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("latin-1"),
        "query_string": b"",
        "headers": headers or [],
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
    }
    status_code = 0
    response_headers: dict[str, str] = {}
    body_chunks: list[bytes] = []
    request_sent = False
    response_done = asyncio.Event()

    async def receive():
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await response_done.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = int(message["status"])
            for k, v in message.get("headers", []):
                key = k.decode("latin-1").lower()
                val = v.decode("latin-1")
                if key in response_headers:
                    response_headers[key] = f"{response_headers[key]}, {val}"
                else:
                    response_headers[key] = val
        elif message["type"] == "http.response.body":
            chunk = message.get("body", b"")
            if chunk:
                body_chunks.append(chunk)
            if not message.get("more_body", False):
                response_done.set()

    await asgi_app(scope, receive, send)
    return status_code, response_headers, body_chunks


class StaticCachingAndGZipTestCase(unittest.TestCase):
    def _create_dist_fixture(self, root: Path) -> tuple[Path, str]:
        dist_dir = root / "dist"
        assets_dir = dist_dir / "assets"
        assets_dir.mkdir(parents=True)

        large_js = "// bundle\n" + ("export const value = 'hello-world';\n" * 40)
        small_js = "console.log('tiny');"

        (dist_dir / "index.html").write_text(
            "<!doctype html><html><body>" + ("<p>SPA</p>" * 80) + "</body></html>",
            encoding="utf-8",
        )
        (dist_dir / "sw.js").write_text(
            "self.addEventListener('fetch', () => {});",
            encoding="utf-8",
        )
        (dist_dir / "manifest.json").write_text(
            '{"name":"AI私教"}',
            encoding="utf-8",
        )
        (dist_dir / "registerSW.js").write_text(
            "if ('serviceWorker' in navigator) {}",
            encoding="utf-8",
        )
        (dist_dir / "workbox-1234abcd.js").write_text(
            "self.__WB_MANIFEST = [];" * 40,
            encoding="utf-8",
        )
        (dist_dir / "favicon.svg").write_text(
            "<svg xmlns='http://www.w3.org/2000/svg'>"
            + ("<rect width='10' height='10'/>" * 30)
            + "</svg>",
            encoding="utf-8",
        )
        (dist_dir / "pwa-192x192.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 1024)
        (dist_dir / "favicon.ico").write_bytes(b"\x00\x00\x01\x00" + b"1" * 600)
        (assets_dir / "index-abc123.js").write_text(
            large_js, encoding="utf-8", newline="\n"
        )
        (assets_dir / "tiny-123.js").write_text(
            small_js, encoding="utf-8", newline="\n"
        )
        return dist_dir, large_js

    def test_static_cache_control_headers_and_assets_gzip(self) -> None:
        """验证 /assets 不可变强缓存与 gzip、根文件 no-cache、workbox immutable 与图标缓存。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            dist_dir, large_js = self._create_dist_fixture(Path(tmp_dir))

            test_app = FastAPI()
            test_app.add_middleware(
                SelectiveGZipMiddleware, minimum_size=500, compresslevel=6
            )
            main.mount_frontend_spa(test_app, dist_dir)

            with TestClient(test_app) as client:
                # 1) /assets 大于 500B 的 JS：immutable + gzip + Vary + 内容完整一致
                res_asset = client.get(
                    "/assets/index-abc123.js",
                    headers={"Accept-Encoding": "gzip"},
                )
                self.assertEqual(res_asset.status_code, 200)
                self.assertEqual(
                    res_asset.headers.get("cache-control"),
                    "public, max-age=31536000, immutable",
                )
                self.assertEqual(res_asset.headers.get("content-encoding"), "gzip")
                self.assertIn("Accept-Encoding", res_asset.headers.get("vary", ""))
                self.assertEqual(res_asset.text, large_js)
                self.assertLess(
                    int(res_asset.headers["content-length"]),
                    len(large_js.encode("utf-8")),
                )

                # 2) /assets 小于 500B 的 JS：仍带 immutable，但不压缩
                res_tiny = client.get(
                    "/assets/tiny-123.js",
                    headers={"Accept-Encoding": "gzip"},
                )
                self.assertEqual(res_tiny.status_code, 200)
                self.assertEqual(
                    res_tiny.headers.get("cache-control"),
                    "public, max-age=31536000, immutable",
                )
                self.assertIsNone(res_tiny.headers.get("content-encoding"))

                # 3) 不接受 gzip 时直接透传不压缩
                res_plain = client.get(
                    "/assets/index-abc123.js",
                    headers={"Accept-Encoding": "identity"},
                )
                self.assertEqual(res_plain.status_code, 200)
                self.assertIsNone(res_plain.headers.get("content-encoding"))
                self.assertEqual(res_plain.text, large_js)

                # 4) /、index.html、sw.js、manifest.json、registerSW.js 锁死 no-cache
                for path in (
                    "/",
                    "/index.html",
                    "/sw.js",
                    "/manifest.json",
                    "/registerSW.js",
                ):
                    res = client.get(path, headers={"Accept-Encoding": "gzip"})
                    self.assertEqual(res.status_code, 200, f"{path} should return 200")
                    self.assertEqual(
                        res.headers.get("cache-control"),
                        "no-cache",
                        f"{path} must enforce Cache-Control: no-cache",
                    )

                # 5) workbox-*.js 强缓存 immutable
                res_wb = client.get(
                    "/workbox-1234abcd.js",
                    headers={"Accept-Encoding": "gzip"},
                )
                self.assertEqual(res_wb.status_code, 200)
                self.assertEqual(
                    res_wb.headers.get("cache-control"),
                    "public, max-age=31536000, immutable",
                )
                self.assertEqual(res_wb.headers.get("content-encoding"), "gzip")

                # 6) 图标文件 1 天缓存；SVG 可 gzip，PNG 不 gzip
                res_svg = client.get(
                    "/favicon.svg", headers={"Accept-Encoding": "gzip"}
                )
                self.assertEqual(res_svg.status_code, 200)
                self.assertEqual(
                    res_svg.headers.get("cache-control"),
                    "public, max-age=86400",
                )
                self.assertEqual(res_svg.headers.get("content-encoding"), "gzip")

                res_png = client.get(
                    "/pwa-192x192.png", headers={"Accept-Encoding": "gzip"}
                )
                self.assertEqual(res_png.status_code, 200)
                self.assertEqual(
                    res_png.headers.get("cache-control"),
                    "public, max-age=86400",
                )
                self.assertIsNone(res_png.headers.get("content-encoding"))

                res_ico = client.get(
                    "/favicon.ico", headers={"Accept-Encoding": "gzip"}
                )
                self.assertEqual(res_ico.status_code, 200)
                self.assertEqual(
                    res_ico.headers.get("cache-control"),
                    "public, max-age=86400",
                )
                self.assertIsNone(res_ico.headers.get("content-encoding"))

            # 7) 直接以原始 ASGI 验证 wire bytes 是合法 gzip 且 Content-Length 精确匹配
            status, headers, chunks = asyncio.run(
                _run_raw_asgi_request(
                    test_app,
                    "/assets/index-abc123.js",
                    headers=[(b"accept-encoding", b"gzip, deflate")],
                )
            )
            raw_wire = b"".join(chunks)
            self.assertEqual(status, 200)
            self.assertEqual(headers.get("content-encoding"), "gzip")
            self.assertEqual(int(headers["content-length"]), len(raw_wire))
            self.assertEqual(gzip.decompress(raw_wire).decode("utf-8"), large_js)

    def test_mock_task_endpoint_gzip_and_roundtrip_integrity(self) -> None:
        """验证真实 app 的 /api/mock_task 启用 gzip 且解压后 JSON 与未压缩响应 100% 一致。"""
        with patch.object(config.settings, "ACCESS_TOKEN", ""), patch.object(
            main, "warmup_tts_connection_async"
        ):
            with TestClient(main.app) as client:
                plain_res = client.get(
                    "/api/mock_task",
                    headers={"Accept-Encoding": "identity"},
                )
                self.assertEqual(plain_res.status_code, 200)
                self.assertIsNone(plain_res.headers.get("content-encoding"))
                expected_json = plain_res.json()

                gzip_res = client.get(
                    "/api/mock_task",
                    headers={"Accept-Encoding": "gzip"},
                )
                self.assertEqual(gzip_res.status_code, 200)
                self.assertEqual(gzip_res.headers.get("content-encoding"), "gzip")
                self.assertIn("Accept-Encoding", gzip_res.headers.get("vary", ""))
                self.assertEqual(gzip_res.json(), expected_json)
                self.assertLess(
                    int(gzip_res.headers["content-length"]),
                    len(plain_res.content),
                )

        # 同步做原始 ASGI 字节级解压核验（同样在 ACCESS_TOKEN="" 隔离上下文内执行）
        with patch.object(config.settings, "ACCESS_TOKEN", ""), patch.object(
            main, "warmup_tts_connection_async"
        ):
            status, headers, chunks = asyncio.run(
                _run_raw_asgi_request(
                    main.app,
                    "/api/mock_task",
                    headers=[(b"accept-encoding", b"gzip")],
                )
            )
        raw_wire = b"".join(chunks)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-encoding"), "gzip")
        self.assertEqual(int(headers["content-length"]), len(raw_wire))
        decompressed = json.loads(gzip.decompress(raw_wire).decode("utf-8"))
        self.assertEqual(decompressed, expected_json)

    def test_sse_response_never_gzipped_and_arrives_chunk_by_chunk(self) -> None:
        """验证 SSE 响应绝对不带 gzip，且每一块在下一块产出前即时直达客户端（物理零缓冲）。"""
        test_app = FastAPI()
        test_app.add_middleware(
            SelectiveGZipMiddleware, minimum_size=50, compresslevel=6
        )

        # 同时覆盖：非 /stream 路径（仅靠 Content-Type: text/event-stream）与 /stream 路径
        events_payload = [
            f"data: {json.dumps({'seq': 1, 'pad': 'A' * 200})}\n\n",
            f"data: {json.dumps({'seq': 2, 'pad': 'B' * 200})}\n\n",
            f"data: {json.dumps({'seq': 3, 'pad': 'C' * 200})}\n\n",
        ]
        gate_events: dict[str, asyncio.Event] = {}

        @test_app.get("/api/test-sse-by-type")
        async def sse_by_type():
            async def gen():
                yield events_payload[0].encode("utf-8")
                await asyncio.wait_for(gate_events["c1"].wait(), timeout=2.0)
                yield events_payload[1].encode("utf-8")
                await asyncio.wait_for(gate_events["c2"].wait(), timeout=2.0)
                yield events_payload[2].encode("utf-8")

            return StreamingResponse(gen(), media_type="text/event-stream")

        @test_app.get("/api/test-sse/stream")
        async def sse_by_path():
            async def gen():
                for item in events_payload:
                    yield item.encode("utf-8")

            return StreamingResponse(gen(), media_type="text/event-stream")

        @test_app.get("/api/test-audio")
        def audio_endpoint():
            return Response(content=b"ID3" + b"0" * 1024, media_type="audio/mpeg")

        # 1) 物理零缓冲实证：只有收到第 1 块才会放行第 2 块，收到第 2 块才放行第 3 块；
        # 若中间件存在任何缓冲，此处必会触发 TimeoutError。
        async def verify_realtime_zero_buffering() -> None:
            gate_events["c1"] = asyncio.Event()
            gate_events["c2"] = asyncio.Event()
            received_chunks: list[bytes] = []
            response_headers: dict[str, str] = {}
            request_sent = False
            response_done = asyncio.Event()

            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": "GET",
                "scheme": "http",
                "path": "/api/test-sse-by-type",
                "raw_path": b"/api/test-sse-by-type",
                "query_string": b"",
                # 故意不传 Accept: text/event-stream，强制考验响应头 Content-Type 直通逻辑
                "headers": [(b"accept-encoding", b"gzip")],
                "client": ("127.0.0.1", 12345),
                "server": ("testserver", 80),
            }

            async def receive():
                nonlocal request_sent
                if not request_sent:
                    request_sent = True
                    return {"type": "http.request", "body": b"", "more_body": False}
                await response_done.wait()
                return {"type": "http.disconnect"}

            async def send(message):
                if message["type"] == "http.response.start":
                    for k, v in message.get("headers", []):
                        response_headers[k.decode("latin-1").lower()] = v.decode(
                            "latin-1"
                        )
                elif message["type"] == "http.response.body":
                    chunk = message.get("body", b"")
                    if chunk:
                        received_chunks.append(chunk)
                        if len(received_chunks) == 1:
                            gate_events["c1"].set()
                        elif len(received_chunks) == 2:
                            gate_events["c2"].set()
                    if not message.get("more_body", False):
                        response_done.set()

            await test_app(scope, receive, send)
            self.assertNotIn("content-encoding", response_headers)
            self.assertTrue(
                response_headers.get("content-type", "").startswith(
                    "text/event-stream"
                )
            )
            self.assertEqual(
                [c.decode("utf-8") for c in received_chunks],
                events_payload,
            )

        asyncio.run(verify_realtime_zero_buffering())

        # 2) /stream 路径与 audio/mpeg 同样绝对不带 gzip
        with TestClient(test_app) as client:
            res_stream = client.get(
                "/api/test-sse/stream",
                headers={"Accept-Encoding": "gzip"},
            )
            self.assertEqual(res_stream.status_code, 200)
            self.assertIsNone(res_stream.headers.get("content-encoding"))
            self.assertEqual(res_stream.text, "".join(events_payload))

            res_audio = client.get(
                "/api/test-audio",
                headers={"Accept-Encoding": "gzip"},
            )
            self.assertEqual(res_audio.status_code, 200)
            self.assertIsNone(res_audio.headers.get("content-encoding"))

    def test_middleware_onion_order_preserves_cors_on_401_and_403(self) -> None:
        """验证中间件洋葱顺序：401/403 仍带 CORS 头，授权通过的 API 正常走 GZip。"""
        with patch.object(
            config.settings, "ACCESS_TOKEN", "secret-token-for-onion-test"
        ), patch.object(main, "warmup_tts_connection_async"):
            with TestClient(main.app) as client:
                # 401 响应仍保留外层 CORS 头
                unauth = client.get(
                    "/api/mock_task",
                    headers={
                        "Origin": "http://localhost:4000",
                        "Accept-Encoding": "gzip",
                    },
                )
                self.assertEqual(unauth.status_code, 401)
                self.assertIn("access-control-allow-origin", unauth.headers)

                # 403 路径穿越响应仍保留外层 CORS 头
                trav = client.get(
                    "/%2e%2e/backend/.env",
                    headers={"Origin": "http://localhost:4000"},
                )
                self.assertEqual(trav.status_code, 403)
                self.assertIn("access-control-allow-origin", trav.headers)

                # 鉴权通过后走内层 GZip
                authed = client.get(
                    "/api/mock_task",
                    headers={
                        "Origin": "http://localhost:4000",
                        "Authorization": "Bearer secret-token-for-onion-test",
                        "Accept-Encoding": "gzip",
                    },
                )
                self.assertEqual(authed.status_code, 200)
                self.assertEqual(authed.headers.get("content-encoding"), "gzip")
                self.assertIn("access-control-allow-origin", authed.headers)

    def test_main_app_middleware_registration_order(self) -> None:
        """显式核验 main.app 中间件栈由外到内包含 CORSMiddleware -> 路径/鉴权 -> SelectiveGZipMiddleware。"""
        classes = [mw.cls for mw in main.app.user_middleware]
        self.assertEqual(classes[0], CORSMiddleware)
        self.assertEqual(classes[-1], SelectiveGZipMiddleware)


if __name__ == "__main__":
    unittest.main()
