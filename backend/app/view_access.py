"""Gate live server/GPU state behind an active GPU reservation.

When ``feature.allow_view_without_gpu`` is disabled, only users who currently
hold an approved GPU application may view server state. Built-in administrators
are always exempt so operations stay possible.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

from . import runtime_config
from .db import SessionLocal, get_db
from .models import GpuApplication, User, utcnow
from .security import get_current_user

CONFIG_KEY = "feature.allow_view_without_gpu"


def has_active_gpu(db: Session, user_id: int) -> bool:
    now = utcnow()
    return db.query(GpuApplication.id).filter(
        GpuApplication.user_id == user_id,
        GpuApplication.status == "approved",
        GpuApplication.start_at <= now,
        GpuApplication.end_at > now,
    ).first() is not None


def _is_admin(user: User | None) -> bool:
    return bool(user and user.role and user.role.code == "admin")


def state_for_user(user: User | None) -> dict:
    allow_without = runtime_config.get_bool(CONFIG_KEY, True)
    if user is None:
        return {
            "restricted": not allow_without,
            "allowed": True,
            "hasActiveGpu": False,
            "exempt": False,
        }
    with SessionLocal() as db:
        active = has_active_gpu(db, user.id)
    exempt = _is_admin(user)
    return {
        "restricted": not allow_without,
        "allowed": allow_without or active or exempt,
        "hasActiveGpu": active,
        "exempt": exempt,
    }


def ws_view_allowed(user: User) -> bool:
    if runtime_config.get_bool(CONFIG_KEY, True):
        return True
    if _is_admin(user):
        return True
    with SessionLocal() as db:
        return has_active_gpu(db, user.id)


def require_server_view(user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)) -> User:
    if runtime_config.get_bool(CONFIG_KEY, True):
        return user
    if _is_admin(user) or has_active_gpu(db, user.id):
        return user
    raise HTTPException(
        status_code=403,
        detail="当前未在使用 GPU，暂时无法查看服务器状态；请先申请并使用 GPU",
    )