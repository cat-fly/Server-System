"""Background sampler: collects host metrics on a fixed interval, keeps a
rolling history for charts and pushes snapshots to WebSocket subscribers."""

from __future__ import annotations

import asyncio
import threading
import time
from collections import deque

from . import collectors, gpu_settings, runtime_config
from .config import Settings, get_settings
from .gpu import gpu as nvidia


class MetricsService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self.process_table = collectors.ProcessTable()
        self.process_rows: list[dict] = []
        self.process_scanned_at: float | None = None
        self.process_scan_seconds = 0.0
        self._prev: dict = {}
        self._last_ts: float | None = None
        self._snapshot: dict = {}
        self._history: deque[dict] = deque(maxlen=self.settings.history_size)
        self._subscribers: set[asyncio.Queue] = set()
        self._task: asyncio.Task | None = None
        self._process_task: asyncio.Task | None = None
        self._collect_lock = threading.Lock()
        self.last_collect_seconds = 0.0
        self.started_at = time.time()

    # ------------------------------------------------------------------ #
    # Sampling
    # ------------------------------------------------------------------ #
    def collect(self) -> dict | None:
        """Builds a fresh snapshot, or returns None if one is already in flight.

        A full scan can occasionally take longer than the sampling interval;
        overlapping scans would only pile up latency, so the tick is dropped.
        """
        if not self._collect_lock.acquire(blocking=False):
            return None
        try:
            return self._collect()
        finally:
            self._collect_lock.release()

    def _collect(self) -> dict:
        started = time.monotonic()
        now = time.time()
        refresh_interval = runtime_config.get_float(
            "monitor.refresh_interval", self.settings.refresh_interval)
        process_interval = max(
            refresh_interval,
            runtime_config.get_float("monitor.process_interval", self.settings.process_interval))
        elapsed = max(0.05, now - self._last_ts) if self._last_ts else refresh_interval
        prev = self._prev
        host_root = self.settings.host_root

        cpu = collectors.collect_cpu(prev.get("cpu"), elapsed)
        memory = collectors.collect_memory(prev.get("memory"), elapsed)
        disk = collectors.collect_disk(prev.get("disk"), elapsed, host_root)
        network = collectors.collect_network(prev.get("network"), elapsed, host_root)
        temperature = collectors.collect_temperatures(host_root)
        gpu_state = self.collect_gpu()

        self.last_collect_seconds = round(time.monotonic() - started, 3)

        snapshot = {
            "ts": now,
            "interval": round(elapsed, 3),
            "collectSeconds": self.last_collect_seconds,
            "system": collectors.collect_system(),
            "cpu": cpu,
            "memory": memory,
            "disk": disk,
            "network": network,
            "temperature": temperature,
            "gpu": gpu_state,
            "processes": collectors.sort_processes(
                self.process_rows, "cpu",
                runtime_config.get_int("monitor.top_processes", self.settings.top_processes)),
            "processScan": {
                "scannedAt": self.process_scanned_at,
                "seconds": self.process_scan_seconds,
                "interval": process_interval,
                "total": len(self.process_rows),
                "details": self.process_table.details_available,
            },
            "environment": {
                "hostRoot": host_root,
                "refreshInterval": refresh_interval,
                "processInterval": process_interval,
                "terminalEnabled": runtime_config.get_bool(
                    "feature.terminal_enabled", self.settings.terminal_enabled),
                "shell": self.settings.shell,
                "authEnabled": True,
                "processControlEnabled": runtime_config.get_bool(
                    "feature.allow_process_control", self.settings.allow_process_control),
            },
        }

        self._prev = {
            "cpu": cpu.pop("sample"),
            "memory": memory.pop("sample"),
            "disk": disk.pop("sample"),
            "network": network.pop("sample"),
        }
        self._last_ts = now
        self._snapshot = snapshot
        self._history.append(self._history_point(snapshot))
        return snapshot

    def scan_processes(self) -> None:
        started = time.monotonic()
        self.process_rows = self.process_table.scan()
        self.process_scan_seconds = round(time.monotonic() - started, 3)
        self.process_scanned_at = time.time()

    def processes(self, sort_by: str = "cpu", limit: int = 100) -> dict:
        """Serves the process table from the last scan - never re-scans."""
        rows = self.process_rows
        return {
            "sort": sort_by,
            "limit": limit,
            "total": len(rows),
            "scannedAt": self.process_scanned_at,
            "scanSeconds": self.process_scan_seconds,
            "details": self.process_table.details_available,
            "processes": collectors.sort_processes(rows, sort_by, limit),
            "byStatus": collectors.count_by_status(rows),
        }

    def collect_gpu(self) -> dict:
        if not nvidia.available:
            return {
                "available": False,
                "reason": nvidia.unavailable_reason or "nvidia-smi not available",
                "driver": {},
                "gpus": [],
            }
        devices = nvidia.gpus()
        if not devices:
            return {
                "available": False,
                "reason": "no NVIDIA GPU detected",
                "driver": nvidia.driver_info(),
                "gpus": [],
            }
        # GPUs hidden by an administrator stay out of dashboards and charts.
        return {"available": True, "reason": None,
                "driver": nvidia.driver_info(),
                "gpus": gpu_settings.filter_visible(devices)}

    @staticmethod
    def _history_point(snapshot: dict) -> dict:
        cpu = snapshot["cpu"]
        mem = snapshot["memory"]["virtual"]
        net = snapshot["network"]
        disk = snapshot["disk"]
        system = snapshot["system"]
        return {
            "ts": round(snapshot["ts"], 2),
            "cpu": cpu["percent"],
            "mem": mem.get("percent"),
            "swap": snapshot["memory"]["swap"].get("percent"),
            "load1": (system.get("loadAverage") or [None])[0],
            "cpuTemp": snapshot["temperature"].get("cpu"),
            "netUp": net["sendRate"],
            "netDown": net["recvRate"],
            "diskRead": disk["readRate"],
            "diskWrite": disk["writeRate"],
            "gpu": [
                {
                    "index": g["index"],
                    "util": g["utilization"],
                    "memUtil": g["memoryUtilization"],
                    "memUsed": g["memory"]["used"],
                    "temp": g["temperature"],
                    "power": g["power"]["draw"],
                }
                for g in snapshot["gpu"]["gpus"]
            ],
        }

    # ------------------------------------------------------------------ #
    # Accessors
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

    def prime(self) -> None:
        # psutil rate counters need one throwaway sample to become meaningful.
        self.collect()

    def prime_processes(self) -> None:
        self.process_table.prime()
        self.scan_processes()

    # ------------------------------------------------------------------ #
    # Pub / sub
    # ------------------------------------------------------------------ #
    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=8)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subscribers.discard(queue)

    async def _loop(self) -> None:
        while True:
            started = time.monotonic()
            try:
                snapshot = await asyncio.to_thread(self.collect)
            except Exception as exc:  # keep streaming even if one sample fails
                snapshot = {"error": f"collect failed: {exc}", "ts": time.time()}

            if snapshot is not None:
                for queue in list(self._subscribers):
                    try:
                        queue.put_nowait(snapshot)
                    except asyncio.QueueFull:
                        try:
                            queue.get_nowait()
                            queue.put_nowait(snapshot)
                        except (asyncio.QueueEmpty, asyncio.QueueFull):
                            pass

            interval = runtime_config.get_float(
                "monitor.refresh_interval", self.settings.refresh_interval)
            await asyncio.sleep(max(0.1, interval - (time.monotonic() - started)))

    async def _process_loop(self) -> None:
        """Scans the process table on its own cadence.

        Kept separate from the metric loop because a full scan can take longer
        than the sampling interval on hosts with many processes.
        """
        try:
            await asyncio.to_thread(self.prime_processes)
        except Exception:
            pass
        while True:
            interval = max(
                runtime_config.get_float("monitor.refresh_interval", self.settings.refresh_interval),
                runtime_config.get_float("monitor.process_interval", self.settings.process_interval),
            )
            await asyncio.sleep(interval)
            try:
                await asyncio.to_thread(self.scan_processes)
            except Exception:
                pass

    async def start(self) -> None:
        if self._task is not None:
            return
        await asyncio.to_thread(self.prime)
        self._task = asyncio.create_task(self._loop())
        self._process_task = asyncio.create_task(self._process_loop())

    async def stop(self) -> None:
        for name in ("_task", "_process_task"):
            task = getattr(self, name)
            if task is None:
                continue
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            setattr(self, name, None)


metrics = MetricsService()
