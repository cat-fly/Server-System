"""Per-server GPU visibility and application switches.

Rows are optional: a GPU without a row is visible and open for applications.
Reads use a short cache because the sampler queries them on every tick.
"""

from __future__ import annotations

import threading
import time

from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import ServerGpuSetting, utcnow

DEFAULTS = {"visible": True, "applicationEnabled": True}

_TTL = 2.0
_lock = threading.Lock()
_cache: dict[tuple[int, int], dict] | None = None
_cache_at = 0.0


def _load() -> dict[tuple[int, int], dict]:
    global _cache, _cache_at
    now = time.monotonic()
    with _lock:
        if _cache is not None and now - _cache_at < _TTL:
            return _cache
    with SessionLocal() as db:
        rows = db.query(ServerGpuSetting).all()
        data = {
            (row.server_id, row.gpu_index): {
                "visible": row.visible,
                "applicationEnabled": row.application_enabled,
            }
            for row in rows
        }
    with _lock:
        _cache = data
        _cache_at = time.monotonic()
    return data


def invalidate() -> None:
    global _cache_at
    with _lock:
        _cache_at = 0.0


def state(server_id: int, index: int) -> dict:
    return _load().get((server_id, index), DEFAULTS).copy()


def is_visible(server_id: int, index: int) -> bool:
    return _load().get((server_id, index), DEFAULTS)["visible"]


def application_enabled(server_id: int, index: int) -> bool:
    return _load().get((server_id, index), DEFAULTS)["applicationEnabled"]


def filter_visible(server_id: int, gpus: list[dict]) -> list[dict]:
    settings = _load()
    return [gpu for gpu in gpus
            if settings.get((server_id, gpu.get("index")), DEFAULTS)["visible"]]


def filter_application(server_id: int, gpus: list[dict]) -> list[dict]:
    settings = _load()
    return [gpu for gpu in gpus
            if settings.get((server_id, gpu.get("index")), DEFAULTS)["applicationEnabled"]]


def all_settings(db: Session, server_id: int) -> dict[int, dict]:
    rows = db.query(ServerGpuSetting).filter(ServerGpuSetting.server_id == server_id).all()
    return {row.gpu_index: row.to_dict() for row in rows}


def update(db: Session, server_id: int, index: int, visible: bool | None = None,
           application_enabled: bool | None = None,
           actor: str | None = None) -> dict:
    row = (
        db.query(ServerGpuSetting)
        .filter(ServerGpuSetting.server_id == server_id,
                ServerGpuSetting.gpu_index == index)
        .first()
    )
    if row is None:
        row = ServerGpuSetting(server_id=server_id, gpu_index=index,
                               visible=True, application_enabled=True)
        db.add(row)
    if visible is not None:
        row.visible = visible
    if application_enabled is not None:
        row.application_enabled = application_enabled
    row.updated_at = utcnow()
    row.updated_by = actor
    db.commit()
    db.refresh(row)
    invalidate()
    return row.to_dict()