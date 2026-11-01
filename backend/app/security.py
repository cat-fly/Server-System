"""JWT authentication, password hashing and RBAC dependencies."""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, WebSocket, status
from sqlalchemy.orm import Session, selectinload

from .config import get_settings
from .db import SessionLocal, get_db
from .models import Role, User

COOKIE_NAME = "ssm_token"
ALGORITHM = "HS256"

# 强密码要求：数字 + 英文字母 + 特殊符号，长度下限由配置管理决定。
PASSWORD_SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?/|~"


def password_problem(password: str, minimum: int) -> str | None:
    """Return the first policy violation, or None when the password is valid."""
    if len(password) < minimum:
        return f"密码至少需要 {minimum} 个字符"
    if len(password.encode("utf-8")) > 72:
        return "密码过长（最多 72 字节）"
    if not any(ch.isascii() and ch.isdigit() for ch in password):
        return "密码必须包含数字"
    if not any(ch.isascii() and ch.isalpha() for ch in password):
        return "密码必须包含英文字母"
    if not any(ch in PASSWORD_SYMBOLS for ch in password):
        return "密码必须包含特殊符号（如 !@#$%^&*）"
    return None


# --------------------------------------------------------------------------- #
# Passwords
# --------------------------------------------------------------------------- #

def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, hashed: str) -> bool:
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))
    except (ValueError, TypeError):
        return False


# --------------------------------------------------------------------------- #
# Tokens
# --------------------------------------------------------------------------- #

@lru_cache(maxsize=1)
def _secret_key() -> str:
    settings = get_settings()
    if settings.secret_key:
        return settings.secret_key
    path = settings.data_dir / "jwt_secret.key"
    if path.is_file():
        return path.read_text(encoding="utf-8").strip()
    value = secrets.token_hex(32)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding="utf-8")
    return value


def create_access_token(user: User, ttl_minutes: int | None = None) -> str:
    if ttl_minutes is None:
        from . import runtime_config

        ttl_minutes = runtime_config.get_int("auth.session_ttl_minutes", 720)
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "account": user.account,
        "role": user.role.code if user.role else "",
        "pwv": user.password_version,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=max(1, ttl_minutes))).timestamp()),
    }
    return jwt.encode(payload, _secret_key(), algorithm=ALGORITHM)


def decode_token(token: str | None) -> dict | None:
    if not token:
        return None
    try:
        return jwt.decode(token, _secret_key(), algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        return None


def token_from_request(request: Request) -> str | None:
    # Cookies or the Authorization header only: a token in the query string
    # leaks into access logs, browser history and Referer headers.
    token = request.cookies.get(COOKIE_NAME)
    if token:
        return token
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


def token_from_ws(websocket: WebSocket) -> str | None:
    token = websocket.cookies.get(COOKIE_NAME)
    if token:
        return token
    header = websocket.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return websocket.query_params.get("token")


def _user_query(db: Session):
    return db.query(User).options(
        selectinload(User.role).selectinload(Role.permissions))


def user_from_token(db: Session, token: str | None) -> User | None:
    payload = decode_token(token)
    if not payload:
        return None
    try:
        user_id = int(payload.get("sub", 0))
    except (TypeError, ValueError):
        return None
    user = _user_query(db).filter(User.id == user_id).first()
    if not user or not user.is_active:
        return None
    if int(payload.get("pwv", -1)) != int(user.password_version):
        return None
    return user


def user_permissions(user: User) -> set[str]:
    if not user.role:
        return set()
    return {p.code for p in user.role.permissions}


# --------------------------------------------------------------------------- #
# Dependencies
# --------------------------------------------------------------------------- #

def get_current_user(request: Request, db: Session = Depends(get_db)) -> User:
    user = user_from_token(db, token_from_request(request))
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录状态已失效，请重新登录",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def get_optional_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    return user_from_token(db, token_from_request(request))


def require_permission(code: str):
    def dependency(user: User = Depends(get_current_user)) -> User:
        if code not in user_permissions(user):
            raise HTTPException(status_code=403, detail=f"缺少权限：{code}")
        return user

    return dependency


def require_any(*codes: str):
    def dependency(user: User = Depends(get_current_user)) -> User:
        granted = user_permissions(user)
        if not any(code in granted for code in codes):
            raise HTTPException(status_code=403, detail=f"缺少权限：{' 或 '.join(codes)}")
        return user

    return dependency


# --------------------------------------------------------------------------- #
# WebSockets
# --------------------------------------------------------------------------- #

def authenticate_ws(websocket: WebSocket, permission: str | None = None) -> User | None:
    """Resolve the JWT on a websocket; returns the ORM user detached from its session.

    Callers only read scalar attributes, so the closed session is harmless.
    """
    with SessionLocal() as db:
        user = user_from_token(db, token_from_ws(websocket))
        if not user:
            return None
        if permission and permission not in user_permissions(user):
            raise PermissionError(permission)
        _ = user.role.code  # force load before the session closes
        return user