"""User, role and permission administration (RBAC)."""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import runtime_config
from ..db import get_db
from ..models import Permission, Role, User
from ..security import (
    get_current_user, hash_password, password_problem, require_any, require_permission,
    user_permissions,
)

router = APIRouter(prefix="/api", tags=["rbac"])

ACCOUNT_RE = re.compile(r"^[A-Za-z0-9_.-]{3,64}$")
_ROLE_CODE_RE = re.compile(r"^[a-z][a-z0-9_-]{1,39}$")

manage_users = require_permission("user.manage")
manage_roles = require_permission("role.manage")
read_rbac = require_any("user.manage", "role.manage")


class RoleCreate(BaseModel):
    code: str
    name: str
    description: str = ""
    permissions: list[str] = []


class RoleUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    permissions: list[str] | None = None


class UserCreate(BaseModel):
    account: str
    name: str
    password: str
    email: str | None = None
    roleId: int


class UserUpdate(BaseModel):
    account: str | None = None
    name: str | None = None
    email: str | None = None
    roleId: int | None = None
    active: bool | None = None


class PasswordReset(BaseModel):
    password: str


# --------------------------------------------------------------------------- #
# Serialisation helpers
# --------------------------------------------------------------------------- #

def _role_or_404(db: Session, role_id: int) -> Role:
    role = db.query(Role).filter(Role.id == role_id).first()
    if role is None:
        raise HTTPException(status_code=404, detail="角色不存在")
    return role


def _clean_permissions(db: Session, codes: list[str]) -> list[Permission]:
    valid = {row.code: row for row in db.query(Permission).all()}
    unknown = [c for c in codes if c not in valid]
    if unknown:
        raise HTTPException(status_code=400, detail=f"未知权限：{', '.join(unknown)}")
    return [valid[c] for c in dict.fromkeys(codes)]


def _assert_within_actor(permission_codes: set[str], actor: User) -> None:
    """No privilege escalation: an operator can only grant what they hold."""
    granted = user_permissions(actor)
    extra = sorted(permission_codes - granted)
    if extra:
        raise HTTPException(
            status_code=403,
            detail=f"不能授予自身不具备的权限：{', '.join(extra)}",
        )


def _check_password(password: str) -> None:
    minimum = runtime_config.get_int("auth.password_min_length", 8)
    problem = password_problem(password, minimum)
    if problem:
        raise HTTPException(status_code=400, detail=problem)


def _check_account(account: str) -> str:
    account = account.strip()
    if not ACCOUNT_RE.match(account):
        raise HTTPException(status_code=400, detail="账号需为 3-64 位字母、数字、下划线、点或短横线")
    return account


def _admin_count(db: Session) -> int:
    return (
        db.query(User)
        .join(Role, User.role_id == Role.id)
        .filter(Role.code == "admin", User.is_active.is_(True))
        .count()
    )


# --------------------------------------------------------------------------- #
# Permissions & roles
# --------------------------------------------------------------------------- #

@router.get("/permissions")
def list_permissions(_: User = Depends(read_rbac), db: Session = Depends(get_db)) -> dict:
    rows = db.query(Permission).order_by(Permission.group_name, Permission.code).all()
    groups: dict[str, list[dict]] = {}
    for row in rows:
        groups.setdefault(row.group_name, []).append(row.to_dict())
    return {
        "permissions": [row.to_dict() for row in rows],
        "groups": [{"group": name, "items": items} for name, items in groups.items()],
    }


@router.get("/roles")
def list_roles(_: User = Depends(read_rbac), db: Session = Depends(get_db)) -> dict:
    roles = db.query(Role).order_by(Role.id).all()
    return {"roles": [role.to_dict() for role in roles]}


@router.post("/roles")
def create_role(payload: RoleCreate, current: User = Depends(manage_roles),
                db: Session = Depends(get_db)) -> dict:
    code = payload.code.strip()
    if not _ROLE_CODE_RE.match(code):
        raise HTTPException(status_code=400, detail="角色标识需为 2-40 位小写字母、数字、下划线或短横线")
    if db.query(Role).filter(Role.code == code).first():
        raise HTTPException(status_code=409, detail="角色标识已存在")
    name = payload.name.strip()
    if not 1 <= len(name) <= 60:
        raise HTTPException(status_code=400, detail="角色名称长度需在 1-60 个字符之间")

    role = Role(code=code, name=name, description=payload.description.strip()[:240],
                is_system=False)
    permissions = _clean_permissions(db, payload.permissions)
    _assert_within_actor({p.code for p in permissions}, current)
    role.permissions = permissions
    db.add(role)
    db.commit()
    db.refresh(role)
    return role.to_dict()


@router.put("/roles/{role_id}")
def update_role(role_id: int, payload: RoleUpdate,
                current: User = Depends(manage_roles), db: Session = Depends(get_db)) -> dict:
    role = _role_or_404(db, role_id)

    if payload.name is not None:
        name = payload.name.strip()
        if not 1 <= len(name) <= 60:
            raise HTTPException(status_code=400, detail="角色名称长度需在 1-60 个字符之间")
        role.name = name
    if payload.description is not None:
        role.description = payload.description.strip()[:240]
    if payload.permissions is not None:
        if role.code == "admin":
            raise HTTPException(status_code=400, detail="管理员角色固定拥有全部权限，不可修改")
        if role.id == current.role_id and "role.manage" not in payload.permissions:
            raise HTTPException(
                status_code=400,
                detail="不能移除当前账号所在角色的「角色与权限管理」权限，否则将无法再管理角色",
            )
        permissions = _clean_permissions(db, payload.permissions)
        _assert_within_actor({p.code for p in permissions}, current)
        role.permissions = permissions

    db.commit()
    db.refresh(role)
    return role.to_dict()


@router.delete("/roles/{role_id}")
def delete_role(role_id: int, _: User = Depends(manage_roles),
                db: Session = Depends(get_db)) -> dict:
    role = _role_or_404(db, role_id)
    if role.is_system:
        raise HTTPException(status_code=400, detail="系统内置角色不可删除")
    if db.query(User).filter(User.role_id == role.id).count() > 0:
        raise HTTPException(status_code=409, detail="该角色下仍有用户，请先调整用户角色")
    db.delete(role)
    db.commit()
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Users
# --------------------------------------------------------------------------- #

@router.get("/users")
def list_users(_: User = Depends(manage_users), db: Session = Depends(get_db)) -> dict:
    users = db.query(User).order_by(User.id).all()
    return {"users": [user.to_dict() for user in users]}


@router.post("/users")
def create_user(payload: UserCreate, current: User = Depends(manage_users),
                db: Session = Depends(get_db)) -> dict:
    account = _check_account(payload.account)
    if db.query(User).filter(User.account == account).first():
        raise HTTPException(status_code=409, detail="该账号已存在")
    name = payload.name.strip()
    if not 1 <= len(name) <= 64:
        raise HTTPException(status_code=400, detail="用户名长度需在 1-64 个字符之间")
    _check_password(payload.password)
    role = _role_or_404(db, payload.roleId)
    _assert_within_actor({p.code for p in role.permissions}, current)
    email = (payload.email or "").strip() or None
    if email and ("@" not in email or " " in email):
        raise HTTPException(status_code=400, detail="邮箱格式不正确")

    user = User(
        account=account, name=name, email=email,
        password_hash=hash_password(payload.password),
        role_id=role.id, is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user.to_dict()


@router.put("/users/{user_id}")
def update_user(user_id: int, payload: UserUpdate,
                current: User = Depends(manage_users), db: Session = Depends(get_db)) -> dict:
    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")

    if payload.account is not None:
        account = _check_account(payload.account)
        if account != user.account and db.query(User).filter(User.account == account).first():
            raise HTTPException(status_code=409, detail="该账号已存在")
        user.account = account
    if payload.name is not None:
        name = payload.name.strip()
        if not 1 <= len(name) <= 64:
            raise HTTPException(status_code=400, detail="用户名长度需在 1-64 个字符之间")
        user.name = name
    if payload.email is not None:
        email = payload.email.strip() or None
        if email and ("@" not in email or " " in email):
            raise HTTPException(status_code=400, detail="邮箱格式不正确")
        user.email = email

    if payload.roleId is not None and payload.roleId != user.role_id:
        if user.id == current.id:
            raise HTTPException(status_code=400, detail="不能修改自己的角色")
        role = _role_or_404(db, payload.roleId)
        _assert_within_actor({p.code for p in role.permissions}, current)
        if user.role and user.role.code == "admin" and role.code != "admin" and _admin_count(db) <= 1:
            raise HTTPException(status_code=400, detail="系统至少需要保留一个启用的管理员")
        user.role_id = role.id

    if payload.active is not None and payload.active != user.is_active:
        if user.id == current.id:
            raise HTTPException(status_code=400, detail="不能停用自己的账号")
        if not payload.active and user.role and user.role.code == "admin" and _admin_count(db) <= 1:
            raise HTTPException(status_code=400, detail="系统至少需要保留一个启用的管理员")
        user.is_active = payload.active

    db.commit()
    db.refresh(user)
    return user.to_dict()


@router.post("/users/{user_id}/password")
def reset_password(user_id: int, payload: PasswordReset,
                   _: User = Depends(manage_users), db: Session = Depends(get_db)) -> dict:
    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    _check_password(payload.password)
    user.password_hash = hash_password(payload.password)
    user.password_version += 1
    db.commit()
    return {"ok": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: int, current: User = Depends(manage_users),
                db: Session = Depends(get_db)) -> dict:
    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    if user.id == current.id:
        raise HTTPException(status_code=400, detail="不能删除自己的账号")
    if user.role and user.role.code == "admin" and _admin_count(db) <= 1:
        raise HTTPException(status_code=400, detail="系统至少需要保留一个启用的管理员")
    db.delete(user)
    db.commit()
    return {"ok": True}