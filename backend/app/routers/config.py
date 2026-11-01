"""Runtime configuration management."""

from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import runtime_config
from ..config import get_settings
from ..db import get_db
from ..models import Setting, User, utcnow
from ..security import require_permission

router = APIRouter(prefix="/api/config", tags=["config"])

manage_config = require_permission("config.manage")
settings = get_settings()


def _mask(url: str) -> str:
    return re.sub(r"(://[^:/@]+:)[^@]+@", r"\1***@", url)


class ConfigUpdate(BaseModel):
    value: Any


@router.get("")
def list_config(_: User = Depends(manage_config), db: Session = Depends(get_db)) -> dict:
    entries = runtime_config.entries(db)
    groups: dict[str, list[dict]] = {}
    for entry in entries:
        groups.setdefault(entry["group"], []).append(entry)
    return {"entries": entries,
            "groups": [{"group": name, "items": items} for name, items in groups.items()]}


@router.get("/system")
def system_parameters(_: User = Depends(manage_config)) -> dict:
    """Deployment-level parameters: shown for transparency, changed via env + restart."""
    from ..gpu import gpu as nvidia

    items = [
        {"key": "SSM_HOST", "label": "监听地址", "value": settings.host},
        {"key": "SSM_PORT", "label": "监听端口", "value": str(settings.port)},
        {"key": "SSM_DATA_DIR", "label": "数据目录", "value": str(settings.data_dir)},
        {"key": "SSM_DATABASE_URL", "label": "数据库连接串",
         "value": _mask(settings.database_url)},
        {"key": "SSM_STATIC_DIR", "label": "前端静态目录", "value": str(settings.static_dir)},
        {"key": "SSM_HOST_ROOT", "label": "宿主机根挂载", "value": settings.host_root or "未挂载（容器视图）"},
        {"key": "SSM_SHELL", "label": "终端 Shell", "value": settings.shell},
        {"key": "SSM_NVIDIA_SMI", "label": "nvidia-smi", "value": nvidia.path or "未找到"},
        {"key": "SSM_CORS_ORIGINS", "label": "跨域白名单",
         "value": ", ".join(settings.cors_origins) or "未配置"},
    ]
    return {
        "note": "部署级参数通过环境变量配置，修改后需要重启容器生效。",
        "items": items,
    }


@router.put("/{key}")
def update_config(key: str, payload: ConfigUpdate, user: User = Depends(manage_config),
                  db: Session = Depends(get_db)) -> dict:
    spec = runtime_config.BY_KEY.get(key)
    if spec is None:
        raise HTTPException(status_code=404, detail="配置项不存在")
    try:
        canonical = runtime_config.coerce(spec, payload.value)
    except runtime_config.ConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    row = db.query(Setting).filter(Setting.key == key).first()
    if row is None:
        row = Setting(key=key, value_type=spec["type"], group_name=spec["group"],
                      label=spec["label"], description=spec["description"])
        db.add(row)
    row.value = canonical
    row.updated_by = user.account
    row.updated_at = utcnow()
    db.commit()

    runtime_config.invalidate()
    _apply_live(key)
    return {"key": key, "value": row.value, "updatedBy": row.updated_by,
            "updatedAt": row.updated_at.isoformat() + "Z"}


def _apply_live(key: str) -> None:
    """Propagate values that a background loop caches at construction time."""
    from ..metrics import metrics

    if key == "monitor.history_size":
        metrics.resize_history(runtime_config.get_int("monitor.history_size", 900))