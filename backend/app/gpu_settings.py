"""Per-GPU visibility and application switches.

Rows are optional: a GPU without a row is visible and open for applications.
Reads use a short cache because the sampler queries them on every tick.
"""

from __future__ import annotations

import threading
import time

from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import GpuSetting, utcnow

DEFAULTS = {"visible": True, "applicationEnabled": True}

_TTL = 2.0
_lock = threading.Lock()
_cache: dict[int, dict] | None = None
_cache_at = 0.0


def _load() -> dict[int, dict]:
    global _cache, _cache_at
    now = time.monotonic()
    with _lock:
        if _cache is not None and now - _cache_at < _TTL:
            return _cache
    with SessionLocal() as db:
        rows = db.query(GpuSetting).all()
        data = {
            row.gpu_index: {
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


def state(index: int) -> dict:
    return _load().get(index, DEFAULTS).copy()


def is_visible(index: int) -> bool:
    return _load().get(index, DEFAULTS)["visible"]


def application_enabled(index: int) -> bool:
    return _load().get(index, DEFAULTS)["applicationEnabled"]


def filter_visible(gpus: list[dict]) -> list[dict]:
    settings = _load()
    return [g for g in gpus if settings.get(g.get("index"), DEFAULTS)["visible"]]


def filter_application(gpus: list[dict]) -> list[dict]:
    settings = _load()
    return [g for g in gpus if settings.get(g.get("index"), DEFAULTS)["applicationEnabled"]]


def all_settings(db: Session) -> dict[int, dict]:
    return {row.gpu_index: row.to_dict() for row in db.query(GpuSetting).all()}


def update(db: Session, index: int, visible: bool | None = None,
           application_enabled: bool | None = None,
           actor: str | None = None) -> dict:
    row = db.query(GpuSetting).filter(GpuSetting.gpu_index == index).first()
    if row is None:
        row = GpuSetting(gpu_index=index, visible=True, application_enabled=True)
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