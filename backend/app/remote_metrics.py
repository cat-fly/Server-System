"""Per-server metrics sampled through SSH.

One :class:`RemoteMetricsService` exists per enabled server. It owns the
snapshot, history and subscribers for that machine, and runs its own sampling
loop inside the central process.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from collections import deque

from . import gpu_settings, runtime_config
from .config import get_settings
from .db import SessionLocal
from .models import Server, utcnow
from .ssh import ssh_pool

settings = get_settings()


def load_server(server_id: int) -> Server | None:
    with SessionLocal() as db:
        return db.get(Server, server_id)


def _server_summary(server: Server) -> dict:
    return {
        "id": server.id,
        "name": server.name,
        "hostname": server.hostname or server.ip,
        "ip": server.ip,
    }


class RemoteMetricsService:
    def __init__(self, server_id: int) -> None:
        self.server_id = server_id
        self._snapshot: dict = {}
        # 以运行时配置为准，配置修改后新建的服务也能拿到正确容量。
        self._history: deque[dict] = deque(
            maxlen=runtime_config.get_int("monitor.history_size", settings.history_size))
        self._subscribers: set[asyncio.Queue] = set()
        self._task: asyncio.Task | None = None
        self._lock = threading.Lock()
        self._process_cache: dict[tuple[str, int], tuple[float, dict]] = {}
        self._gpu_cache: tuple[float, dict] | None = None
        self._last_db_write = 0.0

    # ------------------------------------------------------------------ #
    def _mark_status(self, status: str, error: str | None) -> None:
        now = time.time()
        with SessionLocal() as db:
            server = db.get(Server, self.server_id)
            if server is None:
                return
            changed = server.last_status != status or (server.last_error or "") != (error or "")
            if not changed and now - self._last_db_write < 30:
                return
            server.last_status = status
            server.last_error = error
            if status == "online":
                server.last_seen_at = utcnow()
            db.commit()
        self._last_db_write = now

    @staticmethod
    def _history_point(snapshot: dict) -> dict:
        cpu = snapshot.get("cpu") or {}
        memory = snapshot.get("memory") or {}
        virtual = memory.get("virtual") or {}
        network = snapshot.get("network") or {}
        disk = snapshot.get("disk") or {}
        system = snapshot.get("system") or {}
        return {
            "ts": round(snapshot.get("ts") or time.time(), 2),
            "cpu": cpu.get("percent"),
            "mem": virtual.get("percent"),
            "swap": (memory.get("swap") or {}).get("percent"),
            "load1": (system.get("loadAverage") or [None])[0],
            "cpuTemp": None,
            "netUp": network.get("sendRate"),
            "netDown": network.get("recvRate"),
            "diskRead": disk.get("readRate"),
            "diskWrite": disk.get("writeRate"),
            "gpu": [
                {
                    "index": gpu.get("index"),
                    "util": gpu.get("utilization"),
                    "memUtil": gpu.get("memoryUtilization"),
                    "memUsed": (gpu.get("memory") or {}).get("used"),
                    "temp": gpu.get("temperature"),
                    "power": (gpu.get("power") or {}).get("draw"),
                }
                for gpu in (snapshot.get("gpu") or {}).get("gpus", [])
            ],
        }

    # ------------------------------------------------------------------ #
    def collect_once(self) -> dict | None:
        server = load_server(self.server_id)
        if server is None or not server.enabled:
            return None
        started = time.monotonic()
        top = runtime_config.get_int("monitor.top_processes", settings.top_processes)
        try:
            raw = ssh_pool.run_agent(server, "snapshot", f"--top {max(1, top)}", timeout=30)
            data = json.loads(raw)
        except Exception as exc:  # noqa: BLE001
            message = str(exc)[:400] or "SSH 采集失败"
            self._mark_status("error", message)
            snapshot = {"ts": time.time(), "error": message, "server": _server_summary(server)}
            self._snapshot = snapshot
            return snapshot

        gpu = data.get("gpu") or {}
        gpu["gpus"] = gpu_settings.filter_visible(
            self.server_id, gpu.get("gpus") or [])
        data["gpu"] = gpu
        data["server"] = _server_summary(server)
        data["interval"] = runtime_config.get_float(
            "monitor.refresh_interval", settings.refresh_interval)
        data["collectSeconds"] = round(time.monotonic() - started, 3)
        data["environment"] = {
            "hostRoot": None,
            "historySize": runtime_config.get_int(
                "monitor.history_size", settings.history_size),
            "refreshInterval": runtime_config.get_float(
                "monitor.refresh_interval", settings.refresh_interval),
            "processInterval": runtime_config.get_float(
                "monitor.process_interval", settings.process_interval),
            "terminalEnabled": runtime_config.get_bool(
                "feature.terminal_enabled", settings.terminal_enabled),
            "shell": "/bin/bash",
            "authEnabled": True,
            "processControlEnabled": runtime_config.get_bool(
                "feature.allow_process_control", settings.allow_process_control),
        }
        data.setdefault("temperature", {"sensors": [], "fans": [], "cpu": None, "available": False})
        self._snapshot = data
        self._history.append(self._history_point(data))
        self._mark_status("online", None)
        return data

    # ------------------------------------------------------------------ #
    def processes(self, sort_by: str = "cpu", limit: int = 100) -> dict:
        key = ("memory" if sort_by == "memory" else "cpu", limit)
        cached = self._process_cache.get(key)
        if cached and time.time() - cached[0] < 3:
            return cached[1]
        server = load_server(self.server_id)
        if server is None:
            raise RuntimeError("服务器不存在")
        raw = ssh_pool.run_agent(
            server, "processes",
            f"--sort {key[0]} --limit {max(1, min(500, limit))}", timeout=30)
        data = json.loads(raw)
        data.update({
            "sort": key[0],
            "limit": limit,
            "scanSeconds": data.get("scanSeconds") or 0.0,
            "interval": runtime_config.get_float(
                "monitor.process_interval", settings.process_interval),
        })
        self._process_cache[key] = (time.time(), data)
        return data

    def gpu_processes(self) -> dict:
        server = load_server(self.server_id)
        if server is None:
            raise RuntimeError("服务器不存在")
        raw = ssh_pool.run_agent(server, "gpu-processes", "--limit 300", timeout=30)
        data = json.loads(raw)
        data["processControlEnabled"] = runtime_config.get_bool(
            "feature.allow_process_control", settings.allow_process_control)
        return data

    def gpus(self, max_age: float = 4.0) -> list[dict]:
        if self._gpu_cache and time.time() - self._gpu_cache[0] < max_age:
            return self._gpu_cache[1].get("gpus") or []
        server = load_server(self.server_id)
        if server is None:
            return []
        raw = ssh_pool.run_agent(server, "gpu", timeout=25)
        data = json.loads(raw)
        self._gpu_cache = (time.time(), data)
        return data.get("gpus") or []

    def gpu_state(self) -> dict:
        server = load_server(self.server_id)
        if server is None:
            raise RuntimeError("服务器不存在")
        raw = ssh_pool.run_agent(server, "gpu", timeout=25)
        data = json.loads(raw)
        data["gpus"] = gpu_settings.filter_visible(self.server_id, data.get("gpus") or [])
        data["processControlEnabled"] = runtime_config.get_bool(
            "feature.allow_process_control", settings.allow_process_control)
        self._gpu_cache = (time.time(), data)
        return data

    def invalidate_caches(self) -> None:
        self._process_cache.clear()
        self._gpu_cache = None

    # ------------------------------------------------------------------ #
    @property
    def snapshot(self) -> dict:
        return self._snapshot

    def history(self) -> list[dict]:
        return list(self._history)

    def resize_history(self, size: int) -> None:
        size = max(30, int(size))
        if size == self._history.maxlen:
            return
        self._history = deque(self._history, maxlen=size)

    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=8)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subscribers.discard(queue)

    # ------------------------------------------------------------------ #
    async def run(self) -> None:
        failures = 0
        while True:
            started = time.monotonic()
            try:
                data = await asyncio.to_thread(self.collect_once)
            except Exception:  # noqa: BLE001 - keep sampling after transient failures
                data = None
            if data:
                for queue in list(self._subscribers):
                    try:
                        queue.put_nowait(data)
                    except asyncio.QueueFull:
                        try:
                            queue.get_nowait()
                            queue.put_nowait(data)
                        except (asyncio.QueueEmpty, asyncio.QueueFull):
                            pass
            # A host that cannot be reached is retried with a growing backoff so
            # one dead machine does not burn a worker thread every interval.
            failed = bool(data and data.get("error"))
            failures = failures + 1 if failed else 0
            interval = runtime_config.get_float(
                "monitor.refresh_interval", settings.refresh_interval)
            if failures:
                interval = max(interval, min(30.0, interval * (2 ** min(failures, 3))))
            await asyncio.sleep(max(0.5, interval - (time.monotonic() - started)))

    async def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self.run())

    async def stop(self) -> None:
        if self._task is None:
            return
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        self._task = None


class MetricsHub:
    def __init__(self) -> None:
        self._services: dict[int, RemoteMetricsService] = {}
        self._lock = threading.Lock()
        self._supervisor: asyncio.Task | None = None

    def service(self, server_id: int) -> RemoteMetricsService:
        with self._lock:
            service = self._services.get(server_id)
            if service is None:
                service = RemoteMetricsService(server_id)
                self._services[server_id] = service
            return service

    def existing(self, server_id: int) -> RemoteMetricsService | None:
        with self._lock:
            return self._services.get(server_id)

    async def ensure(self, server_id: int) -> None:
        service = self.service(server_id)
        await service.start()

    async def remove(self, server_id: int) -> None:
        with self._lock:
            service = self._services.pop(server_id, None)
        if service:
            await service.stop()

    def resize_history(self, size: int) -> None:
        for service in list(self._services.values()):
            service.resize_history(size)

    async def _sync(self) -> None:
        with SessionLocal() as db:
            rows = db.query(Server).all()
            enabled = {row.id for row in rows if row.enabled}
            inactive = {row.id for row in rows if not row.enabled}
        for server_id in enabled:
            await self.ensure(server_id)
        for server_id in inactive:
            await self.remove(server_id)
        for server_id in list(self._services):
            if server_id not in enabled and server_id not in inactive:
                await self.remove(server_id)

    async def _supervise(self) -> None:
        while True:
            try:
                await self._sync()
            except Exception:  # noqa: BLE001
                pass
            await asyncio.sleep(10)

    async def start(self) -> None:
        await self._sync()
        if self._supervisor is None:
            self._supervisor = asyncio.create_task(self._supervise())

    async def stop(self) -> None:
        if self._supervisor is not None:
            self._supervisor.cancel()
            try:
                await self._supervisor
            except asyncio.CancelledError:
                pass
            self._supervisor = None
        for server_id in list(self._services):
            await self.remove(server_id)


hub = MetricsHub()