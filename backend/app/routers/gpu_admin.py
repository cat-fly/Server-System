"""Administrator controls for per-GPU visibility and application availability."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .. import gpu_settings
from ..db import get_db
from ..gpu import gpu as nvidia
from ..models import User
from ..security import require_permission
from ..view_access import require_server_view

router = APIRouter(prefix="/api/gpu/admin", tags=["gpu"])

manage_gpu = require_permission("gpu.manage")


class GpuSettingUpdate(BaseModel):
    visible: bool | None = None
    applicationEnabled: bool | None = None


@router.get("", dependencies=[Depends(require_server_view)])
def overview(_: User = Depends(manage_gpu), db: Session = Depends(get_db)) -> dict:
    devices = nvidia.gpus()
    saved = gpu_settings.all_settings(db)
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
    return {
        "available": nvidia.available,
        "reason": nvidia.unavailable_reason,
        "driver": nvidia.driver_info() if nvidia.available else {},
        "gpus": items,
    }


@router.put("/{index}", dependencies=[Depends(require_server_view)])
def update(index: int, payload: GpuSettingUpdate,
           user: User = Depends(manage_gpu),
           db: Session = Depends(get_db)) -> dict:
    if payload.visible is None and payload.applicationEnabled is None:
        raise HTTPException(status_code=400, detail="至少需要修改一个开关")
    if index not in {device["index"] for device in nvidia.gpus()}:
        raise HTTPException(status_code=404, detail=f"GPU {index} 不存在")
    result = gpu_settings.update(
        db, index,
        visible=payload.visible,
        application_enabled=payload.applicationEnabled,
        actor=user.account,
    )
    return result