"""Managed server registry: CRUD, SSH connectivity tests and options."""

from __future__ import annotations

import asyncio
import getpass

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Server, utcnow
from ..remote_metrics import hub, load_server
from ..security import get_current_user, require_permission
from ..ssh import encrypt_password, local_supported, ssh_pool

router = APIRouter(prefix="/api/servers", tags=["servers"])

manage_servers = require_permission("server.manage")


class ServerCreate(BaseModel):
    name: str
    hostname: str = ""
    ip: str = ""
    port: int = 22
    username: str = ""
    password: str = ""
    # ssh = 远程 SSH 接入；local = 直接纳管运行本服务的机器
    transport: str = "ssh"
    enabled: bool = True
    test: bool = True


class ServerUpdate(BaseModel):
    name: str | None = None
    hostname: str | None = None
    ip: str | None = None
    port: int | None = None
    username: str | None = None
    password: str | None = None
    transport: str | None = None
    enabled: bool | None = None


def _clean_text(value: str | None, limit: int) -> str:
    return (value or "").strip()[:limit]


def _gpu_count(server_id: int) -> int:
    service = hub.existing(server_id)
    snapshot = service.snapshot if service else {}
    return len((snapshot.get("gpu") or {}).get("gpus") or [])


def _test_server(server: Server) -> dict:
    try:
        info = ssh_pool.test(server)
        service = hub.service(server.id)
        gpus = service.gpus(max_age=0)
        return {
            "ok": True,
            "hostname": info.get("hostname"),
            "uid": info.get("uid"),
            "python": info.get("python"),
            "pythonVersion": info.get("pythonVersion"),
            "nvidiaSmi": info.get("nvidiaSmi"),
            "sudoNonInteractive": info.get("sudoNonInteractive"),
            "gpuCount": len(gpus),
        }
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)[:400]}


def _set_status(server: Server, result: dict) -> None:
    server.last_status = "online" if result.get("ok") else "error"
    server.last_error = None if result.get("ok") else result.get("error") or "连接失败"
    if result.get("ok"):
        server.last_seen_at = utcnow()
    if result.get("hostname"):
        server.hostname = server.hostname or result["hostname"]


async def _sync_hub(server: Server) -> None:
    """Start/refresh sampling for an enabled server, stop it otherwise."""
    if not server.enabled:
        await hub.remove(server.id)
        return
    service = hub.service(server.id)
    service.invalidate_caches()
    await hub.ensure(server.id)


@router.get("/options")
def server_options(_=Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Lightweight list used by the global server selector on every page."""
    rows = db.query(Server).order_by(Server.id).all()
    items = []
    for row in rows:
        items.append({
            "id": row.id,
            "name": row.name,
            "hostname": row.hostname or row.ip,
            "ip": row.ip,
            "transport": row.transport or "ssh",
            "isLocal": (row.transport or "ssh") == "local",
            "enabled": row.enabled,
            "status": row.last_status,
            "gpuCount": _gpu_count(row.id),
        })
    return {"servers": items}


@router.get("")
def list_servers(_=Depends(manage_servers), db: Session = Depends(get_db)) -> dict:
    rows = db.query(Server).order_by(Server.id).all()
    return {
        "servers": [row.to_dict(_gpu_count(row.id)) for row in rows],
        # 本机模式依赖 /proc，仅在 Linux 部署环境可用
        "localSupported": local_supported(),
    }


def _validate_transport(value: str | None) -> str:
    transport = (value or "ssh").strip().lower()
    if transport not in {"ssh", "local"}:
        raise HTTPException(status_code=400, detail="连接方式只能是 ssh 或 local")
    if transport == "local" and not local_supported():
        raise HTTPException(
            status_code=400,
            detail="本机接入仅在 Linux 部署环境可用（采集依赖 /proc）；当前运行环境请使用 SSH 方式",
        )
    return transport


def _local_defaults() -> tuple[str, str, int]:
    """Placeholder connection values for a local server (never used to connect)."""
    try:
        user = getpass.getuser() or "local"
    except Exception:  # noqa: BLE001 - getpass can fail in minimal containers
        user = "local"
    return "127.0.0.1", user, 22


@router.post("")
async def create_server(payload: ServerCreate, _=Depends(manage_servers),
                        db: Session = Depends(get_db)) -> dict:
    name = _clean_text(payload.name, 80)
    transport = _validate_transport(payload.transport)
    ip = _clean_text(payload.ip, 160)
    username = _clean_text(payload.username, 64)
    if not name:
        raise HTTPException(status_code=400, detail="服务器名称不能为空")
    if db.query(Server).filter(Server.name == name).first():
        raise HTTPException(status_code=409, detail="服务器名称已存在")
    if transport == "local":
        existing_local = db.query(Server).filter(Server.transport == "local").first()
        if existing_local is not None:
            raise HTTPException(status_code=409, detail="已存在本机服务器，只能添加一台")
        ip, username, port = _local_defaults()
        password_enc = ""
    else:
        if not ip or not username:
            raise HTTPException(status_code=400, detail="服务器名称、IP 和用户名不能为空")
        if not 1 <= int(payload.port) <= 65535:
            raise HTTPException(status_code=400, detail="SSH 端口需在 1-65535 之间")
        if not payload.password:
            raise HTTPException(status_code=400, detail="请填写 SSH 密码")
        port = int(payload.port)
        password_enc = encrypt_password(payload.password)
    server = Server(
        name=name,
        hostname=_clean_text(payload.hostname, 160),
        ip=ip,
        ssh_port=port,
        username=username,
        password_enc=password_enc,
        transport=transport,
        enabled=bool(payload.enabled),
    )
    db.add(server)
    db.commit()
    db.refresh(server)
    result = None
    if payload.test:
        result = await asyncio.to_thread(_test_server, server)
        _set_status(server, result)
        db.commit()
        db.refresh(server)
    await _sync_hub(server)
    return {"server": server.to_dict(_gpu_count(server.id)), "test": result}


@router.put("/{server_id}")
async def update_server(server_id: int, payload: ServerUpdate, _=Depends(manage_servers),
                        db: Session = Depends(get_db)) -> dict:
    server = db.get(Server, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    if payload.name is not None:
        name = _clean_text(payload.name, 80)
        if not name:
            raise HTTPException(status_code=400, detail="服务器名称不能为空")
        duplicate = db.query(Server).filter(Server.name == name, Server.id != server_id).first()
        if duplicate:
            raise HTTPException(status_code=409, detail="服务器名称已存在")
        server.name = name
    if payload.hostname is not None:
        server.hostname = _clean_text(payload.hostname, 160)
    if payload.transport is not None:
        transport = _validate_transport(payload.transport)
        if transport != (server.transport or "ssh"):
            if transport == "local":
                other = (db.query(Server)
                         .filter(Server.transport == "local", Server.id != server_id)
                         .first())
                if other is not None:
                    raise HTTPException(status_code=409, detail="已存在本机服务器，只能添加一台")
                server.ip, server.username, server.ssh_port = _local_defaults()
                server.password_enc = ""
            server.transport = transport
    # Local servers have no real connection settings; ignore those fields.
    is_local_now = (server.transport or "ssh") == "local"
    if payload.ip is not None and not is_local_now:
        ip = _clean_text(payload.ip, 160)
        if not ip:
            raise HTTPException(status_code=400, detail="IP 不能为空")
        server.ip = ip
    if payload.port is not None and not is_local_now:
        if not 1 <= int(payload.port) <= 65535:
            raise HTTPException(status_code=400, detail="SSH 端口需在 1-65535 之间")
        server.ssh_port = int(payload.port)
    if payload.username is not None and not is_local_now:
        username = _clean_text(payload.username, 64)
        if not username:
            raise HTTPException(status_code=400, detail="用户名不能为空")
        server.username = username
    if payload.password and not is_local_now:
        server.password_enc = encrypt_password(payload.password)
    if payload.enabled is not None:
        server.enabled = bool(payload.enabled)
    server.updated_at = utcnow()
    db.commit()
    db.refresh(server)
    ssh_pool.invalidate(server.id)
    await _sync_hub(server)
    return {"server": server.to_dict(_gpu_count(server.id))}


@router.delete("/{server_id}")
async def delete_server(server_id: int, _=Depends(manage_servers),
                        db: Session = Depends(get_db)) -> dict:
    server = db.get(Server, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    db.delete(server)
    db.commit()
    ssh_pool.invalidate(server_id)
    await hub.remove(server_id)
    return {"ok": True}


@router.post("/{server_id}/test")
async def test_server(server_id: int, _=Depends(manage_servers),
                      db: Session = Depends(get_db)) -> dict:
    server = load_server(server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    result = await asyncio.to_thread(_test_server, server)
    fresh = db.get(Server, server_id)
    if fresh is not None:
        _set_status(fresh, result)
        db.commit()
        await _sync_hub(fresh)
    return result