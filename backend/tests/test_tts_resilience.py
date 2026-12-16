"""TTS 后端单 Worker 非阻塞、单飞去重、有界内存缓存与超时映射离线回归测试。

全程 0 真实付费 API 调用：通过 patch `_call_cosyvoice` 与 `warmup_tts_connection_async` 离线验证。
"""

from __future__ import annotations

import asyncio
import inspect
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, main  # noqa: E402
from app.api.routes import tts as tts_route  # noqa: E402
from app.services import tts_service  # noqa: E402


def _make_fake_wav(payload_bytes: int = 128) -> bytes:
    """构造最小合法 16kHz 单声道 WAV 字节流（无外部依赖）。"""
    data_size = max(16, payload_bytes)
    riff_size = 36 + data_size
    header = (
        b"RIFF"
        + riff_size.to_bytes(4, "little")
        + b"WAVE"
        + b"fmt "
        + (16).to_bytes(4, "little")
        + (1).to_bytes(2, "little")  # PCM
        + (1).to_bytes(2, "little")  # mono
        + (16000).to_bytes(4, "little")  # sample rate
        + (32000).to_bytes(4, "little")  # byte rate
        + (2).to_bytes(2, "little")  # block align
        + (16).to_bytes(2, "little")  # bits per sample
        + b"data"
        + data_size.to_bytes(4, "little")
    )
    return header + (b"\x00" * data_size)


class TtsResilienceTestCase(unittest.TestCase):
    def setUp(self) -> None:
        if hasattr(tts_service, "clear_tts_cache"):
            tts_service.clear_tts_cache()
        else:
            with tts_service._cache_lock:
                tts_service._cache.clear()
        with tts_service._inflight_lock:
            tts_service._inflight.clear()

    def tearDown(self) -> None:
        if hasattr(tts_service, "clear_tts_cache"):
            tts_service.clear_tts_cache()
        else:
            with tts_service._cache_lock:
                tts_service._cache.clear()
        with tts_service._inflight_lock:
            tts_service._inflight.clear()

    def test_tts_route_is_async_and_does_not_block_health_under_slow_synthesis(self) -> None:
        """慢合成期间并发请求 /api/health 响应必须 < 100ms，证明单 worker 事件循环未被卡死。"""
        self.assertTrue(
            inspect.iscoroutinefunction(tts_route.tts),
            "POST /api/tts 必须为 async def 并显式隔离到独立线程池执行，禁止阻塞事件循环或耗尽默认线程池",
        )

        entered = threading.Event()
        release = threading.Event()
        fake_wav = _make_fake_wav(256)

        def slow_cosyvoice(
            _model: str, _voice: str, _text: str, _api_key: str, _speed: float = 1.0
        ) -> bytes:
            entered.set()
            release.wait(timeout=1.5)
            return fake_wav

        async def scenario() -> tuple[int, float, int]:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as client:
                tts_task = asyncio.create_task(
                    client.post(
                        "/api/tts",
                        json={"text": "并发非阻塞测试语句一二三", "speed": 1.0},
                    )
                )
                # 等待 TTS 确实进入慢合成桩，再发 /api/health
                for _ in range(50):
                    if entered.is_set():
                        break
                    await asyncio.sleep(0.01)
                self.assertTrue(entered.is_set(), "慢合成桩未能进入执行")

                t0 = time.perf_counter()
                health_resp = await client.get("/api/health")
                health_ms = (time.perf_counter() - t0) * 1000.0

                release.set()
                tts_resp = await tts_task
                return health_resp.status_code, health_ms, tts_resp.status_code

        with (
            patch.object(config.settings, "ACCESS_TOKEN", ""),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "offline-test-key"}),
            patch.object(tts_service, "warmup_tts_connection_async"),
            patch.object(tts_service, "_call_cosyvoice", side_effect=slow_cosyvoice),
        ):
            health_status, health_ms, tts_status = asyncio.run(scenario())

        self.assertEqual(health_status, 200)
        self.assertEqual(tts_status, 200)
        self.assertLess(
            health_ms,
            100.0,
            f"慢 TTS 合成期间 /api/health 耗时 {health_ms:.1f}ms >= 100ms，存在事件循环或线程池阻塞",
        )

    def test_concurrent_same_text_hits_single_flight_and_cache(self) -> None:
        """同文本并发请求必须命中单飞去重 + 后续缓存，底层合成函数仅调用 1 次。"""
        call_count = 0
        count_lock = threading.Lock()
        fake_wav = _make_fake_wav(320)

        def counted_cosyvoice(
            _model: str, _voice: str, _text: str, _api_key: str, _speed: float = 1.0
        ) -> bytes:
            nonlocal call_count
            with count_lock:
                call_count += 1
            time.sleep(0.15)
            return fake_wav

        async def scenario() -> tuple[list[int], list[bytes], int]:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as client:
                payload = {"text": "单飞并发去重验证文本", "speed": 1.0}
                responses = await asyncio.gather(
                    *(client.post("/api/tts", json=payload) for _ in range(5))
                )
                cached_resp = await client.post("/api/tts", json=payload)
                return (
                    [r.status_code for r in responses],
                    [r.content for r in responses],
                    cached_resp.status_code,
                )

        with (
            patch.object(config.settings, "ACCESS_TOKEN", ""),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "offline-test-key"}),
            patch.object(tts_service, "warmup_tts_connection_async"),
            patch.object(tts_service, "_call_cosyvoice", side_effect=counted_cosyvoice),
        ):
            statuses, bodies, cached_status = asyncio.run(scenario())

        self.assertEqual(statuses, [200] * 5)
        self.assertEqual(cached_status, 200)
        self.assertTrue(all(body == fake_wav for body in bodies))
        self.assertEqual(call_count, 1, f"期望底层合成仅调用 1 次，实际调用 {call_count} 次")

    def test_single_flight_failure_does_not_stampede_upstream(self) -> None:
        """单飞期间主请求失败，跟随请求必须复用同一错误结果，不得雪崩重打上游。"""
        call_count = 0
        count_lock = threading.Lock()

        def failing_cosyvoice(
            _model: str, _voice: str, _text: str, _api_key: str, _speed: float = 1.0
        ) -> bytes:
            nonlocal call_count
            with count_lock:
                call_count += 1
            time.sleep(0.12)
            raise RuntimeError("Upstream 418 InvalidParameter raw english detail")

        async def scenario() -> list[tuple[int, str]]:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as client:
                payload = {"text": "单飞失败防雪崩验证文本", "speed": 1.0}
                responses = await asyncio.gather(
                    *(client.post("/api/tts", json=payload) for _ in range(4))
                )
                return [
                    (r.status_code, str(r.json().get("detail", "")))
                    for r in responses
                ]

        with (
            patch.object(config.settings, "ACCESS_TOKEN", ""),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "offline-test-key"}),
            patch.object(tts_service, "TTS_MAX_RETRIES", 1),
            patch.object(tts_service, "warmup_tts_connection_async"),
            patch.object(tts_service, "_call_cosyvoice", side_effect=failing_cosyvoice),
        ):
            results = asyncio.run(scenario())

        self.assertEqual(call_count, 1, f"主请求失败后跟随请求重复打上游：实际调用 {call_count} 次")
        for status_code, detail in results:
            self.assertEqual(status_code, 503)
            self.assertNotIn("InvalidParameter", detail)
            self.assertNotIn("raw english", detail)
        with tts_service._inflight_lock:
            self.assertEqual(len(tts_service._inflight), 0)

    def test_upstream_timeout_returns_504_with_clean_chinese_detail(self) -> None:
        """上游合成超时或卡死时必须快速返回 HTTP 504 与清晰中文提示，且不泄漏状态。"""
        self.assertTrue(
            hasattr(tts_service, "TTS_REQUEST_TIMEOUT_SECONDS"),
            "tts_service 必须声明明确的 TTS_REQUEST_TIMEOUT_SECONDS 上限",
        )

        def hanging_cosyvoice(
            _model: str, _voice: str, _text: str, _api_key: str, _speed: float = 1.0
        ) -> bytes:
            time.sleep(0.8)
            return _make_fake_wav(64)

        async def scenario() -> tuple[int, str, float, int]:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as client:
                t0 = time.perf_counter()
                resp = await client.post(
                    "/api/tts",
                    json={"text": "上游超时返回五零四测试文本", "speed": 1.0},
                )
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                health_resp = await client.get("/api/health")
                return (
                    resp.status_code,
                    str(resp.json().get("detail", "")),
                    elapsed_ms,
                    health_resp.status_code,
                )

        with (
            patch.object(config.settings, "ACCESS_TOKEN", ""),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "offline-test-key"}),
            patch.object(tts_service, "TTS_REQUEST_TIMEOUT_SECONDS", 0.12),
            patch.object(tts_service, "TTS_MAX_RETRIES", 1),
            patch.object(tts_service, "warmup_tts_connection_async"),
            patch.object(tts_service, "_call_cosyvoice", side_effect=hanging_cosyvoice),
        ):
            status_code, detail, elapsed_ms, health_status = asyncio.run(scenario())

        self.assertEqual(status_code, 504)
        self.assertEqual(health_status, 200)
        self.assertLess(elapsed_ms, 500.0)
        self.assertIn("超时", detail)
        self.assertNotIn("The request", detail)
        self.assertNotIn("timed out", detail.lower())

    def test_cache_enforces_byte_budget_for_512mb_container(self) -> None:
        """LRU 缓存必须同时受条目数与总字节上限（<= 20 MB）约束，防止撑爆 512 MB 容器。"""
        self.assertTrue(
            hasattr(tts_service, "TTS_CACHE_MAX_BYTES"),
            "tts_service 必须设置 TTS_CACHE_MAX_BYTES 总字节上限",
        )
        self.assertLessEqual(
            getattr(tts_service, "TTS_CACHE_MAX_BYTES", 0),
            20 * 1024 * 1024,
        )
        self.assertTrue(hasattr(tts_service, "get_tts_cache_stats"))

        with (
            patch.object(tts_service, "TTS_CACHE_MAX_BYTES", 1000),
            patch.object(tts_service, "TTS_CACHE_MAX_ITEM_BYTES", 600),
            patch.object(tts_service, "TTS_CACHE_LIMIT", 40),
        ):
            tts_service._set_cache("k1", b"a" * 400)
            tts_service._set_cache("k2", b"b" * 400)
            tts_service._set_cache("k3", b"c" * 400)
            # 超过单条上限的大音频应被跳过，且不得清空已有有效缓存
            tts_service._set_cache("oversized", b"x" * 700)

            stats = tts_service.get_tts_cache_stats()
            self.assertLessEqual(stats["bytes"], 1000)
            self.assertIsNone(tts_service._get_cache("k1"))
            self.assertIsNotNone(tts_service._get_cache("k2"))
            self.assertIsNotNone(tts_service._get_cache("k3"))
            self.assertIsNone(tts_service._get_cache("oversized"))

    def test_unexpected_exception_returns_clean_non_200_without_leaking_inflight(self) -> None:
        """上游抛意外异常时返回清晰非 200 中文提示，不崩溃、不遗留 _inflight 锁。"""
        with (
            patch.object(config.settings, "ACCESS_TOKEN", ""),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "offline-test-key"}),
            patch.object(tts_service, "TTS_MAX_RETRIES", 1),
            patch.object(tts_service, "warmup_tts_connection_async"),
            patch.object(
                tts_service,
                "_call_cosyvoice",
                side_effect=ConnectionError("Connection reset by peer"),
            ),
        ):
            async def run_req() -> tuple[int, str]:
                transport = httpx.ASGITransport(app=main.app)
                async with httpx.AsyncClient(
                    transport=transport, base_url="http://testserver"
                ) as client:
                    resp = await client.post(
                        "/api/tts",
                        json={"text": "异常恢复与清理测试文本", "speed": 1.0},
                    )
                    return resp.status_code, str(resp.json().get("detail", ""))

            status_code, detail = asyncio.run(run_req())

        self.assertIn(status_code, (502, 503, 504))
        self.assertNotIn("Connection reset", detail)
        with tts_service._inflight_lock:
            self.assertEqual(len(tts_service._inflight), 0)


if __name__ == "__main__":
    unittest.main()
