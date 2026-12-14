"""访问门禁鉴权路由：状态查询、口令登录（含防爆破限流）与退出锁定。"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.auth import (
    SESSION_COOKIE_NAME,
    SESSION_MAX_AGE_SECONDS,
    derive_session_token,
    extract_client_ip,
    get_access_token,
    is_auth_enabled,
    is_request_authenticated,
    login_rate_limiter,
    should_use_secure_cookie,
    verify_access_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    token: str = Field(default="", max_length=512)


@router.get("/status")
def auth_status(request: Request) -> JSONResponse:
    """查询当前是否开启口令门禁及请求是否已通过鉴权。"""
    auth_required = is_auth_enabled()
    authenticated = True if not auth_required else is_request_authenticated(request)
    return JSONResponse(
        content={
            "auth_required": auth_required,
            "authenticated": authenticated,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/login")
def auth_login(payload: LoginRequest, request: Request) -> JSONResponse:
    """校验访问口令并在通过时签发 HttpOnly 派生会话 Cookie。"""
    if not is_auth_enabled():
        return JSONResponse(
            content={
                "auth_required": False,
                "authenticated": True,
            },
            headers={"Cache-Control": "no-store"},
        )

    client_ip = extract_client_ip(request)
    retry_after = login_rate_limiter.check_retry_after(client_ip)
    if retry_after is not None:
        return JSONResponse(
            status_code=429,
            content={
                "detail": f"口令错误次数过多，请在 {retry_after} 秒后再试",
                "retry_after": retry_after,
            },
            headers={
                "Retry-After": str(retry_after),
                "Cache-Control": "no-store",
            },
        )

    if not verify_access_token(payload.token):
        login_rate_limiter.record_failure(client_ip)
        return JSONResponse(
            status_code=401,
            content={"detail": "访问口令错误，请检查后重试"},
            headers={"Cache-Control": "no-store"},
        )

    login_rate_limiter.reset(client_ip)
    response = JSONResponse(
        content={
            "auth_required": True,
            "authenticated": True,
        },
        headers={"Cache-Control": "no-store"},
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=derive_session_token(get_access_token()),
        httponly=True,
        secure=should_use_secure_cookie(request),
        samesite="lax",
        path="/",
        max_age=SESSION_MAX_AGE_SECONDS,
    )
    return response


@router.post("/logout")
def auth_logout(request: Request) -> JSONResponse:
    """清除会话 Cookie，立即锁定工作台。"""
    response = JSONResponse(
        content={
            "auth_required": is_auth_enabled(),
            "authenticated": False,
        },
        headers={"Cache-Control": "no-store"},
    )
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=should_use_secure_cookie(request),
    )
    return response
