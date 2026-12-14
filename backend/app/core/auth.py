"""可选 ACCESS_TOKEN 访问门禁、HMAC 会话派生与轻量防爆破限流。

安全设计原则：
1. ACCESS_TOKEN 留空时默认放行，保持本地开发零摩擦；
2. 配置非空 ACCESS_TOKEN 时，仅放行最小公开白名单（health 与 auth 路由），
   其余全部 /api/* 请求在进入路由与付费 AI 调用前物理拦截返回 401；
3. 会话 Cookie 仅存储 HMAC-SHA256(ACCESS_TOKEN, "ai-teacher-session-v1") 定长派生值，
   绝不存放原始明文口令，且校验一律使用 hmac.compare_digest 防时序攻击；
4. 严禁从 URL query 参数读取令牌，避免日志、浏览器历史与代理链路泄漏；
5. 登录失败按客户端 IP 采用 60 秒滑动窗口计数，超过 10 次返回 429 + Retry-After。
"""

from __future__ import annotations

import hashlib
import hmac
import math
import threading
import time
from collections import deque
from collections.abc import Callable

from fastapi import Request
from fastapi.responses import JSONResponse, Response

from app.config import settings

SESSION_COOKIE_NAME = "ai_teacher_session"
SESSION_DERIVATION_MESSAGE = b"ai-teacher-session-v1"
SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
LOGIN_WINDOW_SECONDS = 60.0
LOGIN_MAX_FAILURES = 10
MAX_TRACKED_CLIENT_IPS = 4096


def get_access_token() -> str:
    """获取当前生效的访问口令（已去除首尾空白）。"""
    return (settings.ACCESS_TOKEN or "").strip()


def is_auth_enabled() -> bool:
    """判断是否已启用 ACCESS_TOKEN 访问门禁。"""
    return settings.auth_enabled


def derive_session_token(access_token: str) -> str:
    """基于 HMAC-SHA256 派生定长会话令牌，避免在 Cookie 中明文存放原始口令。"""
    normalized = (access_token or "").strip()
    if not normalized:
        return ""
    return hmac.new(
        normalized.encode("utf-8"),
        SESSION_DERIVATION_MESSAGE,
        hashlib.sha256,
    ).hexdigest()


def verify_access_token(candidate: str | None, *, expected: str | None = None) -> bool:
    """使用常量时间比对校验原始访问口令。"""
    target = get_access_token() if expected is None else (expected or "").strip()
    if not target or not isinstance(candidate, str) or not candidate:
        return False
    return hmac.compare_digest(candidate.encode("utf-8"), target.encode("utf-8"))


def verify_session_cookie(
    cookie_value: str | None,
    *,
    expected_access_token: str | None = None,
) -> bool:
    """使用常量时间比对校验签名会话 Cookie。"""
    target = (
        get_access_token()
        if expected_access_token is None
        else (expected_access_token or "").strip()
    )
    if not target or not isinstance(cookie_value, str) or not cookie_value:
        return False
    expected_signature = derive_session_token(target)
    return hmac.compare_digest(
        cookie_value.encode("utf-8"),
        expected_signature.encode("utf-8"),
    )


def extract_bearer_token(request: Request) -> str | None:
    """从 Authorization 请求头提取 Bearer 令牌。"""
    auth_header = request.headers.get("authorization", "")
    if not auth_header:
        return None
    scheme, sep, credentials = auth_header.strip().partition(" ")
    if not sep or scheme.lower() != "bearer":
        return None
    token = credentials.strip()
    return token or None


def is_request_authenticated(request: Request) -> bool:
    """判断请求是否已通过鉴权（仅接受 HttpOnly 会话 Cookie 或 Bearer 请求头）。"""
    if not is_auth_enabled():
        return True

    cookie_value = request.cookies.get(SESSION_COOKIE_NAME)
    if verify_session_cookie(cookie_value):
        return True

    bearer_token = extract_bearer_token(request)
    if verify_access_token(bearer_token):
        return True

    return False


def should_use_secure_cookie(request: Request) -> bool:
    """根据直接 HTTPS 连接或云反代 X-Forwarded-Proto 动态决定 Secure Cookie 标志。"""
    if request.url.scheme.lower() == "https":
        return True
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    if forwarded_proto:
        first_proto = forwarded_proto.split(",")[0].strip().lower()
        if first_proto == "https":
            return True
    return False


def extract_client_ip(request: Request) -> str:
    """提取客户端真实 IP：CF-Connecting-IP > X-Forwarded-For 首位 > client.host。"""
    cf_ip = request.headers.get("cf-connecting-ip", "").strip()
    if cf_ip:
        return cf_ip

    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        first_ip = xff.split(",")[0].strip()
        if first_ip:
            return first_ip

    if request.client and request.client.host:
        return str(request.client.host).strip() or "unknown"

    return "unknown"


def _public_api_routes() -> frozenset[tuple[str, str]]:
    prefix = settings.API_PREFIX.rstrip("/")
    return frozenset(
        {
            ("GET", f"{prefix}/health"),
            ("HEAD", f"{prefix}/health"),
            ("GET", f"{prefix}/auth/status"),
            ("POST", f"{prefix}/auth/login"),
            ("POST", f"{prefix}/auth/logout"),
        }
    )


def is_api_path(path: str) -> bool:
    """判断路径是否属于后端 /api/* 命名空间。"""
    prefix = settings.API_PREFIX.rstrip("/")
    if not prefix:
        return False
    return path == prefix or path.startswith(f"{prefix}/")


def is_public_api_request(request: Request) -> bool:
    """判断请求是否命中最小公开白名单或 CORS 预检。"""
    method = request.method.upper()
    if method == "OPTIONS":
        return True
    return (method, request.url.path) in _public_api_routes()


class SlidingWindowRateLimiter:
    """按客户端 IP 统计登录失败次数的线程安全 60 秒滑动窗口防爆破限流器。"""

    def __init__(
        self,
        *,
        max_failures: int = LOGIN_MAX_FAILURES,
        window_seconds: float = LOGIN_WINDOW_SECONDS,
        max_tracked_ips: int = MAX_TRACKED_CLIENT_IPS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_failures = max_failures
        self._window_seconds = window_seconds
        self._max_tracked_ips = max_tracked_ips
        self._clock = clock
        self._lock = threading.Lock()
        self._failures: dict[str, deque[float]] = {}

    def _prune_locked(self, bucket: deque[float], now: float) -> None:
        cutoff = now - self._window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

    def _evict_stale_ips_locked(self, now: float) -> None:
        stale_keys: list[str] = []
        for ip, bucket in self._failures.items():
            self._prune_locked(bucket, now)
            if not bucket:
                stale_keys.append(ip)
        for ip in stale_keys:
            self._failures.pop(ip, None)

        while len(self._failures) > self._max_tracked_ips:
            oldest_ip = next(iter(self._failures))
            self._failures.pop(oldest_ip, None)

    def check_retry_after(self, client_ip: str) -> int | None:
        """若该 IP 在窗口内已达到失败阈值，返回需等待的整数秒数；否则返回 None。"""
        now = self._clock()
        with self._lock:
            bucket = self._failures.get(client_ip)
            if not bucket:
                return None
            self._prune_locked(bucket, now)
            if not bucket:
                self._failures.pop(client_ip, None)
                return None
            if len(bucket) >= self._max_failures:
                remaining = self._window_seconds - (now - bucket[0])
                return max(1, math.ceil(remaining))
            return None

    def record_failure(self, client_ip: str) -> int:
        """记录一次失败尝试并返回当前窗口内累计失败次数。"""
        now = self._clock()
        with self._lock:
            bucket = self._failures.get(client_ip)
            if bucket is None:
                bucket = deque()
                self._failures[client_ip] = bucket
            self._prune_locked(bucket, now)
            bucket.append(now)
            if len(self._failures) > self._max_tracked_ips:
                self._evict_stale_ips_locked(now)
            return len(bucket)

    def reset(self, client_ip: str) -> None:
        """登录成功后清理该 IP 的失败计数。"""
        with self._lock:
            self._failures.pop(client_ip, None)

    def clear_all(self) -> None:
        """清空全部限流状态（供单元测试使用）。"""
        with self._lock:
            self._failures.clear()


login_rate_limiter = SlidingWindowRateLimiter()


async def access_token_auth_middleware(request: Request, call_next) -> Response:
    """全局 /api/* 鉴权中间件：未授权请求在进入任何业务路由前直接拦截返回 401。"""
    if not is_api_path(request.url.path):
        return await call_next(request)

    if not is_auth_enabled():
        return await call_next(request)

    if is_public_api_request(request):
        return await call_next(request)

    if is_request_authenticated(request):
        return await call_next(request)

    return JSONResponse(
        status_code=401,
        content={
            "detail": "未授权访问，请先输入访问口令登录",
            "code": "AUTH_REQUIRED",
        },
        headers={"Cache-Control": "no-store"},
    )
