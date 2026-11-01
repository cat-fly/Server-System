"""FastAPI application: REST API, live WebSocket stream, web terminal and SPA."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import collectors, gpu_settings, runtime_config, view_access
from .config import get_settings
from .db import init_db
from .gpu import gpu as nvidia
from .gpu import terminate_process
from .metrics import metrics
from .routers import applications as applications_router
from .routers import auth as auth_router
from .routers import config as config_router
from .routers import gpu_admin as gpu_admin_router
from .routers import users as users_router
from .security import authenticate_ws, require_any, require_permission, user_permissions

__version__ = "2.0.0"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    metrics.resize_history(runtime_config.get_int("monitor.history_size", 900))
    await metrics.start()
    try:
        yield
    finally:
        await metrics.stop()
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

view_dashboard = require_permission("dashboard.view")
view_metrics = require_any("dashboard.view", "gpu.view")
view_gpu = require_permission("gpu.view")
stop_gpu = require_permission("gpu.task.stop")
view_processes = require_permission("process.view")
stop_process = require_permission("process.stop")
use_terminal = require_permission("terminal.use")
server_view = view_access.require_server_view


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "version": __version__,
        "serviceUptime": round(time.time() - metrics.started_at, 1),
        "authEnabled": True,
    }


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #

@app.get("/api/snapshot", dependencies=[Depends(view_metrics), Depends(server_view)])
async def snapshot() -> dict:
    data = metrics.snapshot
    if not data:
        data = await asyncio.to_thread(metrics.collect) or metrics.snapshot
    return data


@app.get("/api/history", dependencies=[Depends(view_metrics), Depends(server_view)])
async def history() -> dict:
    return {"interval": runtime_config.get_float("monitor.refresh_interval", 2.0),
            "points": metrics.history()}


@app.get("/api/system", dependencies=[Depends(view_dashboard), Depends(server_view)])
async def system() -> dict:
    return {
        "system": await asyncio.to_thread(collectors.collect_system),
        "temperature": await asyncio.to_thread(collectors.collect_temperatures, settings.host_root),
    }


@app.get("/api/processes", dependencies=[Depends(view_processes), Depends(server_view)])
async def processes(sort: str = "cpu", limit: int = 100) -> dict:
    limit = max(1, min(500, limit))
    return metrics.processes("memory" if sort == "memory" else "cpu", limit)


class KillRequest(BaseModel):
    force: bool = False
    tree: bool = False


@app.post("/api/processes/{pid}/kill", dependencies=[Depends(stop_process), Depends(server_view)])
async def kill_process(pid: int, payload: KillRequest) -> dict:
    result = await asyncio.to_thread(terminate_process, pid, payload.force, payload.tree)
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error", "kill failed"))
    return {"pid": pid, **result}


@app.get("/api/temperatures", dependencies=[Depends(view_dashboard), Depends(server_view)])
async def temperatures() -> dict:
    return await asyncio.to_thread(collectors.collect_temperatures, settings.host_root)


# --------------------------------------------------------------------------- #
# GPU
# --------------------------------------------------------------------------- #

@app.get("/api/gpu", dependencies=[Depends(view_gpu), Depends(server_view)])
async def gpu_state() -> dict:
    data = await asyncio.to_thread(metrics.collect_gpu)
    data["processControlEnabled"] = runtime_config.get_bool(
        "feature.allow_process_control", True)
    return data


@app.get("/api/gpu/processes",
         dependencies=[Depends(require_permission("gpu.tasks")), Depends(server_view)])
async def gpu_processes() -> dict:
    def _collect() -> dict:
        # Hidden GPUs must not leak through their processes, so build the index
        # map from the visible subset only and drop rows from hidden devices.
        devices = gpu_settings.filter_visible(nvidia.gpus())
        index_by_uuid = {d["uuid"]: d["index"] for d in devices if d.get("uuid")}
        allowed = set(index_by_uuid)
        processes = [p for p in nvidia.processes(index_by_uuid)
                     if p.get("gpuUuid") in allowed]
        return {
            "available": nvidia.available,
            "reason": nvidia.unavailable_reason,
            "gpus": [{"index": d["index"], "name": d["name"], "uuid": d["uuid"]} for d in devices],
            "processes": processes,
        }

    data = await asyncio.to_thread(_collect)
    data["processControlEnabled"] = runtime_config.get_bool(
        "feature.allow_process_control", True)
    return data


@app.post("/api/gpu/processes/{pid}/kill", dependencies=[Depends(stop_gpu), Depends(server_view)])
async def kill_gpu_process(pid: int, payload: KillRequest) -> dict:
    result = await asyncio.to_thread(terminate_process, pid, payload.force, payload.tree)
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
        "shell": settings.shell,
        "hostEnabled": runtime_config.get_bool("feature.host_terminal_enabled", False),
        "hostAllowed": "terminal.host" in user_permissions(user),
        "sessions": terminals.list(),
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

    await websocket.accept()
    queue = metrics.subscribe()
    try:
        initial = metrics.snapshot or await asyncio.to_thread(metrics.collect) or metrics.snapshot
        await websocket.send_json({"type": "snapshot", "data": initial})
        await websocket.send_json({"type": "history", "data": metrics.history()})
        while True:
            item = await queue.get()
            await websocket.send_json({"type": "snapshot", "data": item})
    except (WebSocketDisconnect, RuntimeError, ConnectionError):
        pass
    finally:
        metrics.unsubscribe(queue)


@app.websocket("/ws/terminal")
async def ws_terminal(websocket: WebSocket) -> None:
    params = websocket.query_params
    host_mode = params.get("mode") == "host"

    try:
        user = authenticate_ws(websocket, "terminal.use")
        if not user:
            await websocket.close(code=4401)
            return
        if host_mode:
            authenticate_ws(websocket, "terminal.host")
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
    if host_mode and not runtime_config.get_bool("feature.host_terminal_enabled", False):
        await websocket.send_json({"type": "error", "message": "宿主机终端已在配置管理中关闭"})
        await websocket.close(code=4403)
        return

    from .terminal import terminals

    cols = _bounded_int(params.get("cols"), 80, 20, 500)
    rows = _bounded_int(params.get("rows"), 24, 5, 200)
    cwd = params.get("cwd") or None
    if cwd and not Path(cwd).is_dir():
        cwd = None

    try:
        session = terminals.create(
            asyncio.get_running_loop(), cols, rows, cwd, host=host_mode)
    except RuntimeError as exc:
        await websocket.send_json({"type": "error", "message": str(exc)})
        await websocket.close(code=4429)
        return

    await websocket.send_json({"type": "session", "data": session.info()})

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

    output_task = asyncio.create_task(pump_output())
    input_task = asyncio.create_task(pump_input())
    try:
        await asyncio.wait({output_task, input_task}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in (output_task, input_task):
            task.cancel()
        terminals.remove(session.id)
        try:
            await websocket.close()
        except (RuntimeError, ConnectionError):
            pass


def _bounded_int(value, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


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