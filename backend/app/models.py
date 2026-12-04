"""SQLAlchemy models: RBAC, GPU applications and editable settings."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean, Column, DateTime, ForeignKey, Integer, String, Table, Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def utcnow() -> datetime:
    """Naive UTC timestamp - SQLite has no timezone type, so we stay consistent."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


role_permissions = Table(
    "role_permissions",
    Base.metadata,
    Column("role_id", ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
    Column("permission_code", ForeignKey("permissions.code", ondelete="CASCADE"), primary_key=True),
)


class Permission(Base):
    __tablename__ = "permissions"

    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    group_name: Mapped[str] = mapped_column(String(40), default="通用")
    description: Mapped[str] = mapped_column(String(240), default="")

    roles: Mapped[list["Role"]] = relationship(
        secondary=role_permissions, back_populates="permissions")

    def to_dict(self) -> dict:
        return {
            "code": self.code,
            "name": self.name,
            "group": self.group_name,
            "description": self.description,
        }


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(60))
    description: Mapped[str] = mapped_column(String(240), default="")
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    permissions: Mapped[list[Permission]] = relationship(
        secondary=role_permissions, back_populates="roles", lazy="selectin")
    users: Mapped[list["User"]] = relationship(back_populates="role")

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "code": self.code,
            "name": self.name,
            "description": self.description,
            "isSystem": self.is_system,
            "permissions": sorted(p.code for p in self.permissions),
            "userCount": len(self.users or []),
        }


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(64))
    email: Mapped[str | None] = mapped_column(String(160), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(200))
    # Bumped on every password change so older JWTs can be rejected.
    password_version: Mapped[int] = mapped_column(Integer, default=1)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id"), index=True)
    # JSON object with per-user UI preferences (page sizes, filters, ...).
    prefs: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    role: Mapped[Role] = relationship(back_populates="users", lazy="joined")
    applications: Mapped[list["GpuApplication"]] = relationship(
        back_populates="user", cascade="all, delete-orphan",
        foreign_keys="GpuApplication.user_id")

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "account": self.account,
            "name": self.name,
            "email": self.email,
            "active": self.is_active,
            "role": {
                "id": self.role.id,
                "code": self.role.code,
                "name": self.role.name,
            },
            "createdAt": iso(self.created_at),
            "lastLoginAt": iso(self.last_login_at),
        }


class Server(Base):
    """A managed machine: reached over SSH, or collected in-process (本机)."""

    __tablename__ = "servers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(80), unique=True, index=True)
    hostname: Mapped[str] = mapped_column(String(160), default="")
    ip: Mapped[str] = mapped_column(String(160), index=True)
    ssh_port: Mapped[int] = mapped_column(Integer, default=22)
    username: Mapped[str] = mapped_column(String(64))
    # Fernet token: the plaintext password is never stored or returned.
    password_enc: Mapped[str] = mapped_column(Text, default="")
    # ssh | local - local means "the machine running this service", no SSH.
    transport: Mapped[str] = mapped_column(String(16), default="ssh")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # online | offline | error | unknown
    last_status: Mapped[str] = mapped_column(String(20), default="unknown")
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    def to_dict(self, gpu_count: int = 0) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "hostname": self.hostname,
            "ip": self.ip,
            "port": self.ssh_port,
            "username": self.username,
            "transport": self.transport or "ssh",
            "isLocal": (self.transport or "ssh") == "local",
            "enabled": self.enabled,
            "status": self.last_status,
            "error": self.last_error,
            "lastSeenAt": iso(self.last_seen_at),
            "gpuCount": gpu_count,
            "hasPassword": bool(self.password_enc),
            "createdAt": iso(self.created_at),
            "updatedAt": iso(self.updated_at),
        }


class GpuApplication(Base):
    __tablename__ = "gpu_applications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    server_id: Mapped[int | None] = mapped_column(
        ForeignKey("servers.id", ondelete="CASCADE"), nullable=True, index=True)
    # None means "any available GPU".
    gpu_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    start_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    end_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    purpose: Mapped[str] = mapped_column(Text, default="")
    # pending | approved | rejected | cancelled | released
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    review_comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    reviewer_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # A pending application withdrawn by its owner.
    withdrawn_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # An approved application whose remaining time was released early.
    released_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    user: Mapped[User] = relationship(back_populates="applications", foreign_keys=[user_id])
    reviewer: Mapped[User | None] = relationship(foreign_keys=[reviewer_id])
    server: Mapped[Server | None] = relationship(foreign_keys=[server_id])

    def effective_status(self) -> str:
        if self.status == "approved" and self.end_at < utcnow():
            return "expired"
        return self.status

    def reviewer_label(self) -> str | None:
        if self.reviewer:
            return self.reviewer.name
        if self.reviewed_at and self.reviewer_id is None and self.status in {"approved", "released"}:
            return "系统自动审核"
        return None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "userId": self.user_id,
            "userName": self.user.name if self.user else None,
            "userAccount": self.user.account if self.user else None,
            "serverId": self.server_id,
            "serverName": self.server.name if self.server else None,
            "gpuIndex": self.gpu_index,
            "startAt": iso(self.start_at),
            "endAt": iso(self.end_at),
            "purpose": self.purpose,
            "status": self.effective_status(),
            "reviewComment": self.review_comment,
            "reviewerName": self.reviewer_label(),
            "reviewedAt": iso(self.reviewed_at),
            "withdrawnAt": iso(self.withdrawn_at),
            "releasedAt": iso(self.released_at),
            "createdAt": iso(self.created_at),
        }


class Setting(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[str] = mapped_column(String(2000), default="")
    value_type: Mapped[str] = mapped_column(String(16), default="string")
    group_name: Mapped[str] = mapped_column(String(40), default="通用")
    label: Mapped[str] = mapped_column(String(80), default="")
    description: Mapped[str] = mapped_column(String(400), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
    updated_by: Mapped[str | None] = mapped_column(String(64), nullable=True)


class ServerGpuSetting(Base):
    """Per-server, per-GPU presentation and application switches."""

    __tablename__ = "server_gpu_settings"

    server_id: Mapped[int] = mapped_column(
        ForeignKey("servers.id", ondelete="CASCADE"), primary_key=True)
    gpu_index: Mapped[int] = mapped_column(Integer, primary_key=True)
    visible: Mapped[bool] = mapped_column(Boolean, default=True)
    application_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
    updated_by: Mapped[str | None] = mapped_column(String(64), nullable=True)

    def to_dict(self) -> dict:
        return {
            "serverId": self.server_id,
            "gpuIndex": self.gpu_index,
            "visible": self.visible,
            "applicationEnabled": self.application_enabled,
            "updatedAt": iso(self.updated_at),
            "updatedBy": self.updated_by,
        }


class LoginLog(Base):
    """Lightweight audit trail for sign-in attempts."""

    __tablename__ = "login_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account: Mapped[str] = mapped_column(String(64), index=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    success: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)