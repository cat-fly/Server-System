"""Idempotent bootstrap of permissions, roles, settings and the first admin."""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from . import runtime_config
from .config import get_settings
from .models import Permission, Role, Setting, User, role_permissions
from .permissions import ALL_PERMISSIONS, DEFAULT_ROLES, PERMISSIONS
from .security import hash_password

log = logging.getLogger("server-system.seed")


def seed_all(db: Session) -> None:
    _seed_permissions(db)
    _seed_roles(db)
    _seed_settings(db)
    _seed_admin(db)
    db.commit()


def _seed_permissions(db: Session) -> None:
    existing = {row.code: row for row in db.query(Permission).all()}
    for code, name, group, description in PERMISSIONS:
        row = existing.get(code)
        if row is None:
            db.add(Permission(code=code, name=name, group_name=group, description=description))
        else:
            row.name, row.group_name, row.description = name, group, description
    # Drop permissions that were removed from the catalogue (e.g. dashboard.gpu
    # after GPU status moved to its own dashboard).
    valid = {code for code, *_ in PERMISSIONS}
    stale = [code for code in existing if code not in valid]
    if stale:
        db.execute(role_permissions.delete().where(
            role_permissions.c.permission_code.in_(stale)))
        db.query(Permission).filter(Permission.code.in_(stale)).delete(synchronize_session=False)
    db.flush()


def _seed_roles(db: Session) -> None:
    by_code = {row.code: row for row in db.query(Role).all()}
    permission_rows = {row.code: row for row in db.query(Permission).all()}

    for code, spec in DEFAULT_ROLES.items():
        role = by_code.get(code)
        if role is None:
            role = Role(code=code, name=spec["name"], description=spec["description"],
                        is_system=True)
            db.add(role)
            db.flush()
            role.permissions = [permission_rows[c] for c in spec["permissions"] if c in permission_rows]
        else:
            role.name = spec["name"]
            role.description = spec["description"]
            role.is_system = True
            if code == "admin":
                # Administrators are superusers: always keep the full set.
                role.permissions = [permission_rows[c] for c in ALL_PERMISSIONS if c in permission_rows]
            else:
                # Newly introduced module permissions are added to built-in
                # roles on upgrade; existing customisations are preserved.
                current = {p.code for p in role.permissions}
                missing = [permission_rows[c] for c in spec["permissions"]
                           if c in permission_rows and c not in current]
                if missing:
                    role.permissions = list(role.permissions) + missing
    db.flush()


def _seed_settings(db: Session) -> None:
    existing = {row.key: row for row in db.query(Setting).all()}
    for spec in runtime_config.CATALOG:
        row = existing.get(spec["key"])
        if row is None:
            db.add(Setting(
                key=spec["key"],
                value=runtime_config.env_seed_value(spec),
                value_type=spec["type"],
                group_name=spec["group"],
                label=spec["label"],
                description=spec["description"],
                updated_by="system",
            ))
        else:
            row.value_type = spec["type"]
            row.group_name = spec["group"]
            row.label = spec["label"]
            row.description = spec["description"]
    db.flush()
    runtime_config.invalidate()


def _seed_admin(db: Session) -> None:
    if db.query(User).count() > 0:
        return
    settings = get_settings()
    admin_role = db.query(Role).filter(Role.code == "admin").first()
    if admin_role is None:
        return
    db.add(User(
        account=settings.admin_account,
        name=settings.admin_name,
        email=settings.admin_email,
        password_hash=hash_password(settings.admin_password),
        role_id=admin_role.id,
        is_active=True,
    ))
    db.flush()
    log.warning(
        "created bootstrap administrator %r - change the password after first login",
        settings.admin_account,
    )