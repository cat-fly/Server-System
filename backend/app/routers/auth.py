"""Authentication, session status and self-service profile endpoints."""

from __future__ import annotations

import json
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import runtime_config, view_access
from ..config import get_settings
from ..db import get_db
from ..gpu import gpu as nvidia
from ..models import LoginLog, User, utcnow
from ..security import (
    COOKIE_NAME, create_access_token, get_current_user, get_optional_user,
    hash_password, password_problem, user_permissions, verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])
settings = get_settings()

MAX_FAILURES = 8
FAILURE_WINDOW = 300.0
_failures: dict[str, list[float]] = {}


def _record_failure(key: str) -> None:
    now = time.time()
    hits = [t for t in _failures.get(key, []) if now - t < FAILURE_WINDOW]
    hits.append(now)
    _failures[key] = hits


def _too_many(key: str) -> bool:
    now = time.time()
    hits = [t for t in _failures.get(key, []) if now - t < FAILURE_WINDOW]
    _failures[key] = hits
    return len(hits) >= MAX_FAILURES


def _parse_prefs(user: User | None) -> dict:
    """Per-user UI preferences, stored as a JSON object on the user row."""
    if not user or not user.prefs:
        return {}
    try:
        data = json.loads(user.prefs)
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def session_payload(user: User | None) -> dict:
    perms = sorted(user_permissions(user)) if user else []
    return {
        "authEnabled": True,
        "authenticated": user is not None,
        "user": user.to_dict() if user else None,
        "permissions": perms,
        "prefs": _parse_prefs(user),
        "terminalEnabled": runtime_config.get_bool("feature.terminal_enabled", True),
        "processControlEnabled": runtime_config.get_bool("feature.allow_process_control", True),
        "shell": settings.shell,
        "hostRoot": settings.host_root,
        "gpuAvailable": nvidia.available,
        "refreshInterval": runtime_config.get_float("monitor.refresh_interval", 2.0),
        "passwordMinLength": runtime_config.get_int("auth.password_min_length", 8),
        "serverView": view_access.state_for_user(user),
        "application": {
            "enabled": runtime_config.get_bool("gpu.application_enabled", True),
            "maxDays": runtime_config.get_int("gpu.application_max_days", 7),
            "autoApprove": runtime_config.get_bool("gpu.application_auto_approve", False),
            "multiServer": runtime_config.get_bool("gpu.allow_multi_server", True),
            "multiGpuSameServer": runtime_config.get_bool(
                "gpu.allow_multi_gpu_same_server", False),
            "pageSize": runtime_config.get_int("ui.application_page_size", 10),
            "notice": runtime_config.get_str("ui.gpu_application_notice", ""),
        },
    }


class LoginRequest(BaseModel):
    account: str
    password: str


class ProfileUpdate(BaseModel):
    name: str
    account: str
    email: str | None = None


class PasswordChange(BaseModel):
    current: str
    new: str


def _set_session_cookie(response: JSONResponse, token: str, request: Request) -> None:
    ttl = runtime_config.get_int("auth.session_ttl_minutes", 720) * 60
    response.set_cookie(
        COOKIE_NAME, token,
        max_age=ttl, httponly=True, samesite="lax",
        secure=request.url.scheme == "https", path="/",
    )


@router.get("/status")
def status(request: Request, db: Session = Depends(get_db)) -> dict:
    return session_payload(get_optional_user(request, db))


@router.get("/me")
def me(user: User = Depends(get_current_user)) -> dict:
    return session_payload(user)


@router.post("/login")
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    account = payload.account.strip()
    ip = request.client.host if request.client else None
    key = f"{ip}:{account.lower()}"

    if _too_many(key):
        raise HTTPException(status_code=429, detail="登录失败次数过多，请稍后再试")

    user = db.query(User).filter(User.account == account).first()
    ok = bool(user and user.is_active and verify_password(payload.password, user.password_hash))
    db.add(LoginLog(account=account[:64], ip=ip, success=ok))
    db.commit()

    if not ok:
        _record_failure(key)
        raise HTTPException(
            status_code=401,
            detail="账号已被停用" if user is not None and not user.is_active else "账号或密码错误",
        )

    user.last_login_at = utcnow()
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    body = {"ok": True, "token": token, **session_payload(user)}
    response = JSONResponse(body)
    _set_session_cookie(response, token, request)
    return response


@router.post("/logout")
def logout():
    response = JSONResponse({"ok": True})
    response.delete_cookie(COOKIE_NAME, path="/")
    return response


@router.put("/profile")
def update_profile(payload: ProfileUpdate, request: Request,
                   user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    name = payload.name.strip()
    account = payload.account.strip()
    email = (payload.email or "").strip() or None

    if not 1 <= len(name) <= 64:
        raise HTTPException(status_code=400, detail="用户名长度需在 1-64 个字符之间")
    if not 3 <= len(account) <= 64 or not all(c.isalnum() or c in "_.-" for c in account):
        raise HTTPException(status_code=400, detail="账号需为 3-64 位字母、数字、下划线、点或短横线")
    if email and ("@" not in email or len(email) > 160 or " " in email):
        raise HTTPException(status_code=400, detail="邮箱格式不正确")

    clash = db.query(User).filter(User.account == account, User.id != user.id).first()
    if clash:
        raise HTTPException(status_code=409, detail="该账号已被占用")

    user.name = name
    user.account = account
    user.email = email
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    response = JSONResponse({"ok": True, **session_payload(user)})
    _set_session_cookie(response, token, request)
    return response


@router.put("/prefs")
def update_prefs(payload: dict, user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)) -> dict:
    """Merge per-user UI preferences; a null value removes the key."""
    if len(payload) > 64:
        raise HTTPException(status_code=400, detail="一次最多提交 64 个偏好项")
    prefs = _parse_prefs(user)
    for key, value in payload.items():
        name = str(key)[:64]
        if not name or not isinstance(name, str):
            continue
        if value is None:
            prefs.pop(name, None)
        else:
            if not isinstance(value, (str, int, float, bool, dict, list)):
                raise HTTPException(status_code=400, detail=f"偏好项 {name} 的值类型不支持")
            prefs[name] = value
    serialized = json.dumps(prefs, ensure_ascii=False)
    if len(serialized) > 16000:
        raise HTTPException(status_code=400, detail="偏好数据过大")
    user.prefs = serialized
    db.commit()
    return {"ok": True, "prefs": prefs}


@router.post("/password")
def change_password(payload: PasswordChange, request: Request,
                    user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not verify_password(payload.current, user.password_hash):
        raise HTTPException(status_code=400, detail="当前密码不正确")
    minimum = runtime_config.get_int("auth.password_min_length", 8)
    problem = password_problem(payload.new, minimum)
    if problem:
        raise HTTPException(status_code=400, detail=f"新{problem}")
    if payload.new == payload.current:
        raise HTTPException(status_code=400, detail="新密码不能与当前密码相同")

    user.password_hash = hash_password(payload.new)
    user.password_version += 1
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    response = JSONResponse({"ok": True, **session_payload(user)})
    _set_session_cookie(response, token, request)
    return response