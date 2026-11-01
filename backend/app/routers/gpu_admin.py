"""Administrator controls for per-GPU visibility and application availability."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import gpu_settings
from ..db import get_db
from ..models import Server, User
from ..remote_metrics import hub
from ..security import require_permission
from ..view_access import require_server_view

router = APIRouter(prefix="/api/gpu/admin", tags=["gpu"])

manage_gpu = require_permission("gpu.manage")


class GpuSettingUpdate(BaseModel):
    visible: bool | None = None
    applicationEnabled: bool | None = None


def _server(db: Session, server_id: int) -> Server:
    server = db.get(Server, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    return server


def _devices(server_id: int) -> list[dict]:
    try:
        return hub.service(server_id).gpus()
    except Exception:  # noqa: BLE001
        return []


@router.get("", dependencies=[Depends(require_server_view)])
def overview(serverId: int = Query(...), _: User = Depends(manage_gpu),
             db: Session = Depends(get_db)) -> dict:
    server = _server(db, serverId)
    devices = _devices(serverId)
    saved = gpu_settings.all_settings(db, serverId)
    items = []
    for device in devices:
        setting = saved.get(device["index"], {
            "gpuIndex": device["index"],
            "visible": True,
            "applicationEnabled": True,
            "updatedAt": None,
            "updatedBy": None,
        })
        items.append({**device, **setting})
    reason = None if devices else (server.last_error or "该服务器未检测到 GPU")
    return {
        "serverId": serverId,
        "serverName": server.name,
        "available": bool(devices),
        "reason": reason,
        "driver": {"driverVersion": devices[0].get("driverVersion")} if devices else {},
        "gpus": items,
    }


@router.put("/{index}", dependencies=[Depends(require_server_view)])
def update(index: int, payload: GpuSettingUpdate,
           serverId: int = Query(...),
           user: User = Depends(manage_gpu),
           db: Session = Depends(get_db)) -> dict:
    if payload.visible is None and payload.applicationEnabled is None:
        raise HTTPException(status_code=400, detail="至少需要修改一个开关")
    _server(db, serverId)
    if index not in {device["index"] for device in _devices(serverId)}:
        raise HTTPException(status_code=404, detail=f"GPU {index} 不存在")
    result = gpu_settings.update(
        db, serverId, index,
        visible=payload.visible,
        application_enabled=payload.applicationEnabled,
        actor=user.account,
    )
    return result