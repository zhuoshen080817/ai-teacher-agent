"""ACCESS_TOKEN 访问门禁、HMAC 会话派生、Cookie/Bearer 鉴权与防爆破限流离线单测。

全程使用临时 SQLite 数据库并屏蔽外部预热，0 真实付费 API 调用。
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database, main  # noqa: E402
from app.core import auth as auth_core  # noqa: E402


class AccessTokenAuthGateTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir = tempfile.TemporaryDirectory()
        db_path = Path(self._tmp_dir.name) / "test_auth.db"
        self._engine = database.create_db_engine(f"sqlite:///{db_path.as_posix()}")
        database.Base.metadata.create_all(bind=self._engine)
        self._session_factory = sessionmaker(
            bind=self._engine, autocommit=False, autoflush=False
        )

        def override_get_db():
            db = self._session_factory()
            try:
                yield db
            finally:
                db.close()

        main.app.dependency_overrides[database.get_db] = override_get_db
        auth_core.login_rate_limiter.clear_all()

    def tearDown(self) -> None:
        main.app.dependency_overrides.pop(database.get_db, None)
        auth_core.login_rate_limiter.clear_all()
        self._engine.dispose()
        self._tmp_dir.cleanup()

    def _make_client(self, access_token: str):
        return patch.object(config.settings, "ACCESS_TOKEN", access_token), patch.object(
            main, "warmup_tts_connection_async"
        )

    def test_open_mode_when_access_token_is_empty(self) -> None:
        """免密模式（ACCESS_TOKEN=""）：/api/auth/status 返 auth_required=false，业务只读接口直通。"""
        token_patch, tts_patch = self._make_client("")
        with token_patch, tts_patch:
            with TestClient(main.app) as client:
                status_res = client.get("/api/auth/status")
                self.assertEqual(status_res.status_code, 200)
                self.assertEqual(
                    status_res.json(),
                    {"auth_required": False, "authenticated": True},
                )

                health_res = client.get("/api/health")
                self.assertEqual(health_res.status_code, 200)

                folders_res = client.get("/api/folders")
                self.assertEqual(folders_res.status_code, 200)

    def test_gate_blocks_protected_routes_and_allows_health_probe(self) -> None:
        """门禁模式：/api/health 始终 200；未授权调业务路由与 query token 均 401。"""
        secret = "test-secret-123"
        token_patch, tts_patch = self._make_client(secret)
        with token_patch, tts_patch:
            with TestClient(main.app) as client:
                # 1) Render 健康探针不带任何口令必须始终 200
                health_res = client.get("/api/health")
                self.assertEqual(health_res.status_code, 200)
                self.assertEqual(health_res.json().get("status"), "ok")

                # 2) 状态接口表明已开启门禁且未登录
                status_res = client.get("/api/auth/status")
                self.assertEqual(status_res.status_code, 200)
                self.assertEqual(
                    status_res.json(),
                    {"auth_required": True, "authenticated": False},
                )

                # 3) 未授权调用各类受保护业务路由必须全部 401 JSON
                protected_calls = [
                    ("GET", "/api/folders", {}),
                    ("GET", "/api/tasks", {}),
                    ("POST", "/api/upload", {}),
                    ("POST", "/api/tts", {"json": {"text": "你好"}}),
                    ("POST", "/api/quiz_feedback/stream", {"json": {}}),
                    ("POST", "/api/companion_chat", {"json": {}}),
                ]
                for method, path, kwargs in protected_calls:
                    res = client.request(method, path, **kwargs)
                    self.assertEqual(
                        res.status_code,
                        401,
                        f"{method} {path} 预期 401，实际 {res.status_code}",
                    )
                    self.assertEqual(
                        res.headers["content-type"].split(";")[0],
                        "application/json",
                    )

                # 4) 严禁通过 URL query 参数传递令牌（防止代理/浏览器历史日志泄漏）
                query_res = client.get(f"/api/folders?token={secret}")
                self.assertEqual(query_res.status_code, 401)
                query_res_2 = client.get(f"/api/folders?access_token={secret}")
                self.assertEqual(query_res_2.status_code, 401)

                # 5) 伪造明文口令作为 Cookie 必须被拒绝
                with TestClient(main.app) as forged_client:
                    forged_client.cookies.set(auth_core.SESSION_COOKIE_NAME, secret)
                    forged_res = forged_client.get("/api/folders")
                    self.assertEqual(forged_res.status_code, 401)

    def test_login_cookie_bearer_logout_and_rotation_flow(self) -> None:
        """完整鉴权闭环：正确口令下发 HttpOnly 派生 Cookie -> 放行 -> Bearer 放行 -> 退出恢复 401。"""
        secret = "test-secret-123"
        token_patch, tts_patch = self._make_client(secret)
        with token_patch, tts_patch:
            # 1) 模拟 Render 边缘 HTTPS 终结后以 HTTP + X-Forwarded-Proto: https 转发容器
            with TestClient(main.app, base_url="http://testserver") as proxy_client:
                proxy_login = proxy_client.post(
                    "/api/auth/login",
                    json={"token": secret},
                    headers={"X-Forwarded-Proto": "https"},
                )
                self.assertEqual(proxy_login.status_code, 200)
                proxy_cookie_hdr = proxy_login.headers.get("set-cookie", "")
                self.assertIn(f"{auth_core.SESSION_COOKIE_NAME}=", proxy_cookie_hdr)
                self.assertIn("HttpOnly", proxy_cookie_hdr)
                self.assertIn("Secure", proxy_cookie_hdr)
                self.assertIn("samesite=lax", proxy_cookie_hdr.lower())
                # Cookie 中绝不包含原始明文口令
                self.assertNotIn(secret, proxy_cookie_hdr)

            # 2) 公网 HTTPS 浏览器完整闭环：登录种 Secure Cookie -> 放行 -> 退出恢复 401
            with TestClient(main.app, base_url="https://testserver") as client:
                login_res = client.post(
                    "/api/auth/login",
                    json={"token": secret},
                )
                self.assertEqual(login_res.status_code, 200)
                self.assertEqual(
                    login_res.json(),
                    {"auth_required": True, "authenticated": True},
                )
                set_cookie_header = login_res.headers.get("set-cookie", "")
                self.assertIn("HttpOnly", set_cookie_header)
                self.assertIn("Secure", set_cookie_header)
                self.assertNotIn(secret, set_cookie_header)

                cookie_val = client.cookies.get(auth_core.SESSION_COOKIE_NAME)
                self.assertIsNotNone(cookie_val)
                self.assertNotEqual(cookie_val, secret)
                self.assertEqual(cookie_val, auth_core.derive_session_token(secret))

                # 携带 Cookie 访问受保护接口与状态接口均放行
                status_authed = client.get("/api/auth/status")
                self.assertEqual(status_authed.status_code, 200)
                self.assertEqual(
                    status_authed.json(),
                    {"auth_required": True, "authenticated": True},
                )
                folders_authed = client.get("/api/folders")
                self.assertEqual(folders_authed.status_code, 200)

                # 退出登录后清除 Cookie，再次访问业务接口恢复 401
                logout_res = client.post("/api/auth/logout")
                self.assertEqual(logout_res.status_code, 200)
                self.assertEqual(
                    logout_res.json(),
                    {"auth_required": True, "authenticated": False},
                )
                after_logout = client.get("/api/folders")
                self.assertEqual(after_logout.status_code, 401)

                # 使用 Authorization: Bearer <token> 无需 Cookie 亦可放行
                bearer_res = client.get(
                    "/api/folders",
                    headers={"Authorization": f"Bearer {secret}"},
                )
                self.assertEqual(bearer_res.status_code, 200)

            # 3) 本地 HTTP（无 X-Forwarded-Proto: https）登录时不带 Secure 且 Cookie 正常回传
            with TestClient(main.app, base_url="http://testserver") as http_client:
                http_login = http_client.post(
                    "/api/auth/login",
                    json={"token": secret},
                )
                self.assertEqual(http_login.status_code, 200)
                http_cookie_hdr = http_login.headers.get("set-cookie", "")
                self.assertIn("HttpOnly", http_cookie_hdr)
                self.assertNotIn("Secure", http_cookie_hdr)
                self.assertEqual(http_client.get("/api/folders").status_code, 200)

            # 4) 轮换 ACCESS_TOKEN 后旧会话 Cookie 立即失效
            old_cookie = auth_core.derive_session_token(secret)
            with patch.object(config.settings, "ACCESS_TOKEN", "rotated-secret-456"):
                with TestClient(main.app, base_url="https://testserver") as rot_client:
                    rot_client.cookies.set(auth_core.SESSION_COOKIE_NAME, old_cookie)
                    rotated_res = rot_client.get("/api/folders")
                    self.assertEqual(rotated_res.status_code, 401)

    def test_login_rate_limit_blocks_after_10_failures_and_resets_on_success(self) -> None:
        """错口令返 401，单 IP 60 秒内连错 10 次后第 11 次返 429 + Retry-After；其他 IP 不受影响。"""
        secret = "test-secret-123"
        token_patch, tts_patch = self._make_client(secret)
        with token_patch, tts_patch:
            with TestClient(main.app) as client:
                attacker_headers = {"X-Forwarded-For": "203.0.113.9, 10.0.0.1"}

                # 连续 10 次错误口令 -> 401
                for attempt in range(1, 11):
                    res = client.post(
                        "/api/auth/login",
                        json={"token": f"wrong-{attempt}"},
                        headers=attacker_headers,
                    )
                    self.assertEqual(res.status_code, 401)

                # 第 11 次尝试 -> 429 + Retry-After
                blocked_res = client.post(
                    "/api/auth/login",
                    json={"token": "wrong-11"},
                    headers=attacker_headers,
                )
                self.assertEqual(blocked_res.status_code, 429)
                self.assertIn("Retry-After", blocked_res.headers)
                retry_after_val = int(blocked_res.headers["Retry-After"])
                self.assertGreaterEqual(retry_after_val, 1)
                self.assertLessEqual(retry_after_val, 60)

                # 另一客户端 IP（优先 CF-Connecting-IP）不受影响，且登录成功后清零失败计数
                normal_headers = {
                    "CF-Connecting-IP": "198.51.100.7",
                    "X-Forwarded-For": "203.0.113.9",
                }
                for _ in range(3):
                    wrong = client.post(
                        "/api/auth/login",
                        json={"token": "bad"},
                        headers=normal_headers,
                    )
                    self.assertEqual(wrong.status_code, 401)

                ok = client.post(
                    "/api/auth/login",
                    json={"token": secret},
                    headers=normal_headers,
                )
                self.assertEqual(ok.status_code, 200)
                self.assertIsNone(
                    auth_core.login_rate_limiter.check_retry_after("198.51.100.7")
                )

    def test_cors_preflight_and_401_headers(self) -> None:
        """CORS 预检 OPTIONS 正常放行，且未授权 401 响应仍携带合法 CORS 响应头。"""
        token_patch, tts_patch = self._make_client("test-secret-123")
        with token_patch, tts_patch:
            with TestClient(main.app) as client:
                preflight = client.options(
                    "/api/folders",
                    headers={
                        "Origin": "http://localhost:4000",
                        "Access-Control-Request-Method": "GET",
                    },
                )
                self.assertEqual(preflight.status_code, 200)
                self.assertEqual(
                    preflight.headers.get("access-control-allow-origin"),
                    "http://localhost:4000",
                )

                unauth = client.get(
                    "/api/folders",
                    headers={"Origin": "http://localhost:4000"},
                )
                self.assertEqual(unauth.status_code, 401)
                self.assertEqual(
                    unauth.headers.get("access-control-allow-origin"),
                    "http://localhost:4000",
                )

    def test_sliding_window_limiter_expires_after_window(self) -> None:
        """60 秒窗口滑动过期后自动解除封禁。"""
        now = [1000.0]
        limiter = auth_core.SlidingWindowRateLimiter(
            max_failures=10,
            window_seconds=60.0,
            clock=lambda: now[0],
        )
        for _ in range(10):
            limiter.record_failure("1.2.3.4")
        self.assertEqual(limiter.check_retry_after("1.2.3.4"), 60)

        now[0] += 35.0
        self.assertEqual(limiter.check_retry_after("1.2.3.4"), 25)

        now[0] += 26.0
        self.assertIsNone(limiter.check_retry_after("1.2.3.4"))


if __name__ == "__main__":
    unittest.main()
