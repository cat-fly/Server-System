"""FastAPI application: REST API, live WebSocket stream, web terminal and SPA."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy.orm import Session

from . import runtime_config, view_access
from .config import get_settings
from .db import SessionLocal, get_db, init_db
from .models import Server
from .remote_metrics import hub, load_server
from .routers import applications as applications_router
from .routers import auth as auth_router
from .routers import config as config_router
from .routers import gpu_admin as gpu_admin_router
from .routers import servers as servers_router
from .routers import users as users_router
from .security import authenticate_ws, require_any, require_permission, user_permissions
from .ssh import is_local, ssh_pool

__version__ = "3.0.0"
STARTED_AT = time.time()


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    hub.resize_history(runtime_config.get_int("monitor.history_size", 900))
    await hub.start()
    try:
        yield
    finally:
        await hub.stop()
        from .terminal import terminals

        terminals.close_all()


settings = get_settings()
app = FastAPI(title="Server System", version=__version__, lifespan=lifespan)

if settings.cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )


_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "font-src 'self' data:; "
    "connect-src 'self' ws: wss:; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    response.headers.setdefault("Content-Security-Policy", _CSP)
    if request.url.scheme == "https":
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


app.include_router(auth_router.router)
app.include_router(users_router.router)
app.include_router(applications_router.router)
app.include_router(config_router.router)
app.include_router(gpu_admin_router.router)
app.include_router(servers_router.router)

view_dashboard = require_permission("dashboard.view")
view_metrics = require_any("dashboard.view", "gpu.view")
view_gpu = require_permission("gpu.view")
stop_gpu = require_permission("gpu.task.stop")
view_processes = require_permission("process.view")
stop_process = require_permission("process.stop")
use_terminal = require_permission("terminal.use")
server_view = view_access.require_server_view


def resolve_server_id(server_id: int | None = None, db: Session | None = None) -> int:
    """Pick the requested server, or the first enabled one when omitted."""
    if db is None:
        with SessionLocal() as session:
            return resolve_server_id(server_id, session)
    if server_id is not None:
        row = db.get(Server, server_id)
        if row is None:
            raise HTTPException(status_code=404, detail="服务器不存在")
        return row.id
    row = db.query(Server).filter(Server.enabled.is_(True)).order_by(Server.id).first()
    if row is None:
        raise HTTPException(status_code=400, detail="尚未配置服务器，请先在「服务器管理」中添加")
    return row.id


def server_scope(server_id: int | None = Query(None, alias="serverId"),
                 db: Session = Depends(get_db)) -> int:
    return resolve_server_id(server_id, db)


def _require_server(server_id: int) -> Server:
    server = load_server(server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    return server


def _is_disabled(server_id: int) -> bool:
    """A disabled server is not sampled, so live endpoints must say why."""
    server = load_server(server_id)
    return server is None or not server.enabled


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "version": __version__,
        "serviceUptime": round(time.time() - STARTED_AT, 1),
        "authEnabled": True,
    }


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #

@app.get("/api/snapshot", dependencies=[Depends(view_metrics), Depends(server_view)])
async def snapshot(sid: int = Depends(server_scope)) -> dict:
    if _is_disabled(sid):
        # Keep the shape predictable: an explicit error beats an empty object.
        return {"ts": time.time(), "error": "该服务器已停用，启用后才能查看实时数据。"}
    service = hub.service(sid)
    data = service.snapshot
    if not data:
        data = await asyncio.to_thread(service.collect_once) or service.snapshot
    return data


@app.get("/api/history", dependencies=[Depends(view_metrics), Depends(server_view)])
async def history(sid: int = Depends(server_scope)) -> dict:
    return {"interval": runtime_config.get_float("monitor.refresh_interval", 2.0),
            "points": hub.service(sid).history()}


@app.get("/api/system", dependencies=[Depends(view_dashboard), Depends(server_view)])
async def system(sid: int = Depends(server_scope)) -> dict:
    service = hub.service(sid)
    data = service.snapshot or await asyncio.to_thread(service.collect_once) or service.snapshot
    return {
        "system": data.get("system") or {},
        "temperature": data.get("temperature") or {"sensors": [], "fans": [], "cpu": None,
                                                   "available": False},
    }


@app.get("/api/processes", dependencies=[Depends(view_processes), Depends(server_view)])
async def processes(sort: str = "cpu", limit: int = 100,
                    sid: int = Depends(server_scope)) -> dict:
    limit = max(1, min(500, limit))
    key = "memory" if sort == "memory" else "cpu"
    if _is_disabled(sid):
        return {
            "sort": key, "limit": limit, "total": 0, "scannedAt": None,
            "scanSeconds": 0.0, "details": False, "processes": [], "byStatus": {},
        }
    try:
        return await asyncio.to_thread(hub.service(sid).processes, key, limit)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from None


class KillRequest(BaseModel):
    force: bool = False
    tree: bool = False


@app.post("/api/processes/{pid}/kill", dependencies=[Depends(stop_process), Depends(server_view)])
async def kill_process(pid: int, payload: KillRequest,
                       sid: int = Depends(server_scope)) -> dict:
    if not runtime_config.get_bool("feature.allow_process_control", True):
        raise HTTPException(status_code=400, detail="管理员已关闭进程控制")
    server = _require_server(sid)
    result = await asyncio.to_thread(ssh_pool.kill, server, pid, payload.force, payload.tree)
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error", "kill failed"))
    return {"pid": pid, **result}


@app.get("/api/temperatures", dependencies=[Depends(view_dashboard), Depends(server_view)])
async def temperatures(sid: int = Depends(server_scope)) -> dict:
    data = hub.service(sid).snapshot
    return data.get("temperature") or {"sensors": [], "fans": [], "cpu": None, "available": False}


# --------------------------------------------------------------------------- #
# GPU
# --------------------------------------------------------------------------- #

@app.get("/api/gpu", dependencies=[Depends(view_gpu), Depends(server_view)])
async def gpu_state(sid: int = Depends(server_scope)) -> dict:
    if _is_disabled(sid):
        return {
            "available": False,
            "reason": "该服务器已停用，启用后才能查看 GPU 状态。",
            "driver": {},
            "gpus": [],
            "processControlEnabled": runtime_config.get_bool(
                "feature.allow_process_control", True),
        }
    try:
        return await asyncio.to_thread(hub.service(sid).gpu_state)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from None


@app.get("/api/gpu/processes",
         dependencies=[Depends(require_permission("gpu.tasks")), Depends(server_view)])
async def gpu_processes(sid: int = Depends(server_scope)) -> dict:
    try:
        return await asyncio.to_thread(hub.service(sid).gpu_processes)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from None


@app.post("/api/gpu/processes/{pid}/kill", dependencies=[Depends(stop_gpu), Depends(server_view)])
async def kill_gpu_process(pid: int, payload: KillRequest,
                           sid: int = Depends(server_scope)) -> dict:
    if not runtime_config.get_bool("feature.allow_process_control", True):
        raise HTTPException(status_code=400, detail="管理员已关闭进程控制")
    server = _require_server(sid)
    result = await asyncio.to_thread(ssh_pool.kill, server, pid, payload.force, payload.tree)
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error", "kill failed"))
    return {"pid": pid, **result}


# --------------------------------------------------------------------------- #
# Terminal
# --------------------------------------------------------------------------- #

@app.get("/api/terminal/sessions")
async def terminal_sessions(user=Depends(use_terminal), _=Depends(server_view)) -> dict:
    from .terminal import terminals

    return {
        "enabled": runtime_config.get_bool("feature.terminal_enabled", True),
        "shell": "ssh",
        # Only expose the caller's own shells (admins see everything).
        "sessions": terminals.list(user.id, include_all=_is_admin(user)),
    }


# --------------------------------------------------------------------------- #
# WebSockets
# --------------------------------------------------------------------------- #

@app.websocket("/ws/stream")
async def ws_stream(websocket: WebSocket) -> None:
    user = authenticate_ws(websocket)
    if not user:
        await websocket.close(code=4401)
        return
    if not ({"dashboard.view", "gpu.view"} & user_permissions(user)):
        await websocket.close(code=4403)
        return
    if not view_access.ws_view_allowed(user):
        await websocket.close(code=4403)
        return

    raw_server = websocket.query_params.get("serverId")
    try:
        sid = resolve_server_id(int(raw_server) if raw_server else None)
    except HTTPException as exc:
        await websocket.close(code=4404 if exc.status_code == 404 else 4400)
        return

    if _is_disabled(sid):
        # A disabled server has no sampler; send an explicit error instead of an
        # empty payload, which the UI would try to render as a full snapshot.
        # The socket stays open so the client does not spin on reconnects.
        await websocket.accept()
        await websocket.send_json({
            "type": "snapshot",
            "data": {
                "ts": time.time(),
                "error": "该服务器已停用，启用后才能查看实时数据。",
            },
        })
        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break
        except (WebSocketDisconnect, RuntimeError):
            pass
        return

    service = hub.service(sid)
    await websocket.accept()
    queue = service.subscribe()
    try:
        initial = service.snapshot or await asyncio.to_thread(service.collect_once) or service.snapshot
        await websocket.send_json({"type": "snapshot", "data": initial})
        await websocket.send_json({"type": "history", "data": service.history()})
        while True:
            item = await queue.get()
            await websocket.send_json({"type": "snapshot", "data": item})
    except (WebSocketDisconnect, RuntimeError, ConnectionError):
        pass
    finally:
        service.unsubscribe(queue)


@app.websocket("/ws/terminal")
async def ws_terminal(websocket: WebSocket) -> None:
    params = websocket.query_params

    try:
        user = authenticate_ws(websocket, "terminal.use")
        if not user:
            await websocket.close(code=4401)
            return
        if not view_access.ws_view_allowed(user):
            await websocket.close(code=4403)
            return
    except PermissionError:
        await websocket.close(code=4403)
        return

    await websocket.accept()

    if not runtime_config.get_bool("feature.terminal_enabled", True):
        await websocket.send_json({"type": "error", "message": "terminal is disabled"})
        await websocket.close(code=4403)
        return

    from .terminal import terminals

    cols = _bounded_int(params.get("cols"), 80, 20, 500)
    rows = _bounded_int(params.get("rows"), 24, 5, 200)
    cwd = params.get("cwd") or None
    if cwd and not Path(cwd).is_dir():
        cwd = None

    raw_server = params.get("serverId")
    attach_id = params.get("sessionId")
    try:
        attach_server = int(raw_server) if raw_server else None
    except ValueError:
        attach_server = None
    session = None

    # Re-attach: the page was switched or refreshed but the shell is still alive.
    if attach_id:
        existing = terminals.get(attach_id)
        # A shell is bound to the machine it was opened on, so a stale tab id from
        # another server must not hijack it.
        if (existing is None or not existing.alive
                or getattr(existing, "server_id", None) != attach_server):
            try:
                await websocket.send_json({"type": "expired"})
                await websocket.close(code=4404)
            except (WebSocketDisconnect, RuntimeError):
                pass
            return
        if not terminals.belongs_to(existing, user.id, _is_admin(user)):
            try:
                await websocket.send_json({"type": "error", "message": "无权访问该终端会话"})
                await websocket.close(code=4403)
            except (WebSocketDisconnect, RuntimeError):
                pass
            return
        existing.mark_attached()
        existing.resize(cols, rows)
        session = existing
        try:
            await websocket.send_json({"type": "session", "data": session.info()})
            replay = session.snapshot()
            for start in range(0, len(replay), 32768):
                await websocket.send_bytes(replay[start:start + 32768])
        except (WebSocketDisconnect, RuntimeError):
            session.mark_detached()
            return

    if session is None and raw_server:
        try:
            server = _require_server(resolve_server_id(int(raw_server)))
        except (ValueError, HTTPException) as exc:
            message = getattr(exc, "detail", None) or "服务器不存在"
            await websocket.send_json({"type": "error", "message": str(message)})
            await websocket.close(code=4404)
            return
        try:
            if is_local(server):
                # 本机服务器：直接开本地 PTY，不经过 SSH。
                session = await asyncio.to_thread(
                    terminals.create,
                    asyncio.get_running_loop(), cols, rows, cwd, user.id, server.id)
            else:
                # Opening an SSH shell blocks until the connection is established;
                # keep it off the event loop so other sessions stay responsive.
                session = await asyncio.to_thread(
                    terminals.create_remote,
                    server, asyncio.get_running_loop(), cols, rows, user.id)
        except RuntimeError as exc:
            try:
                await websocket.send_json({"type": "error", "message": str(exc)})
                await websocket.close(code=4429)
            except (WebSocketDisconnect, RuntimeError):
                pass
            return

    if session is None:
        try:
            session = await asyncio.to_thread(
                terminals.create,
                asyncio.get_running_loop(), cols, rows, cwd, user.id)
        except RuntimeError as exc:
            try:
                await websocket.send_json({"type": "error", "message": str(exc)})
                await websocket.close(code=4429)
            except (WebSocketDisconnect, RuntimeError):
                pass
            return

    if attach_id is None:
        try:
            await websocket.send_json({"type": "session", "data": session.info()})
        except (WebSocketDisconnect, RuntimeError):
            terminals.remove(session.id)
            return

    async def pump_output() -> None:
        while True:
            item = await session.queue.get()
            if isinstance(item, tuple):
                await websocket.send_json(item[1])
                if item[1].get("type") == "exit":
                    return
            else:
                await websocket.send_bytes(item)

    async def pump_input() -> None:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                return
            raw = message.get("bytes")
            if raw:
                session.write(raw)
                continue
            text = message.get("text")
            if not text:
                continue
            try:
                payload = json.loads(text)
            except json.JSONDecodeError:
                session.write(text.encode("utf-8", "replace"))
                continue
            kind = payload.get("type")
            if kind == "input":
                session.write(str(payload.get("data", "")).encode("utf-8", "replace"))
            elif kind == "resize":
                session.resize(
                    _bounded_int(payload.get("cols"), session.cols, 20, 500),
                    _bounded_int(payload.get("rows"), session.rows, 5, 200),
                )
            elif kind == "ping":
                await websocket.send_json({"type": "pong"})
            elif kind == "close":
                # The user closed the tab: drop the shell for real.
                terminals.remove(session.id)
                return

    output_task = asyncio.create_task(pump_output())
    input_task = asyncio.create_task(pump_input())
    try:
        await asyncio.wait({output_task, input_task}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in (output_task, input_task):
            task.cancel()
        # Keep the shell alive for re-attach (page switch / refresh).
        session.mark_detached()
        try:
            await websocket.close()
        except (RuntimeError, ConnectionError):
            pass


def _bounded_int(value, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


def _is_admin(user) -> bool:
    return bool(user and user.role and user.role.code == "admin")


# --------------------------------------------------------------------------- #
# Static SPA
# --------------------------------------------------------------------------- #

_assets = settings.static_dir / "assets"
if _assets.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_assets)), name="assets")


@app.get("/{full_path:path}", include_in_schema=False)
async def spa(request: Request, full_path: str):
    index = settings.static_dir / "index.html"
    if not index.is_file():
        return JSONResponse({
            "service": "Server System API",
            "version": __version__,
            "docs": "/docs",
            "hint": "frontend bundle not found; build it or mount it at "
                    f"{settings.static_dir} (see Dockerfile)",
        }, status_code=200)

    candidate = (settings.static_dir / full_path).resolve()
    root = settings.static_dir.resolve()
    if full_path and root in candidate.parents and candidate.is_file():
        return FileResponse(candidate)
    return FileResponse(index)


def run() -> None:
    import uvicorn
    # Explicit WS keepalive: a browser that vanishes without a TCP FIN would
    # otherwise pin its PTY session open forever. A dead peer is now detected
    # within ping_interval + ping_timeout and the session is reaped.
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level="info",
        ws_ping_interval=20.0,
        ws_ping_timeout=20.0,
    )


if __name__ == "__main__":
    run()