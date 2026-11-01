"""NVIDIA GPU discovery through nvidia-smi.

nvidia-smi is preferred over pynvml because it needs no extra binary wheels and
is injected into the container by the NVIDIA runtime. Output values such as
``[N/A]``, ``[Not Supported]`` and ``[Insufficient Permissions]`` are normalised
to ``None``.
"""

from __future__ import annotations

import os
import locale
import re
import shutil
import signal
import subprocess
import threading
import time

import psutil

from .config import get_settings

_UNIT_RE = re.compile(r"(-?\d+(?:\.\d+)?)")
_INVALID = {"", "[n/a]", "n/a", "[not supported]", "[insufficient permissions]", "not permitted", "none"}

# Fields every supported driver understands.
_CORE_FIELDS = [
    "index", "name", "uuid", "pci.bus_id", "driver_version", "pstate",
    "temperature.gpu", "utilization.gpu", "utilization.memory",
    "memory.total", "memory.used", "memory.free",
    "power.draw", "power.limit", "fan.speed",
    "clocks.current.graphics", "clocks.current.sm", "clocks.current.memory",
    "persistence_mode", "compute_mode",
]

# Nice to have, unsupported on some GPUs/drivers - queried separately.
_EXTRA_FIELDS = [
    "temperature.memory", "power.default_limit", "power.max_limit", "power.min_limit",
    "enforced.power.limit", "clocks.max.graphics", "clocks.max.sm", "clocks.max.memory",
    "pcie.link.gen.current", "pcie.link.gen.max", "pcie.link.width.current",
    "pcie.link.width.max", "ecc.mode.current", "ecc.errors.corrected.volatile.total",
    "ecc.errors.uncorrected.volatile.total", "retired_pages.pending",
    "encoder.stats.sessionCount", "encoder.stats.averageFps", "serial", "vbios_version",
    "utilization.decoder", "utilization.encoder", "display_mode", "display_active",
]

_APP_FIELDS = ["gpu_uuid", "pid", "process_name", "used_memory"]

# Matches "python", "python3", "python3.11", "/usr/bin/python", "python.exe" ...
_PYTHON_RE = re.compile(r"(^|[/\\\s])(python[0-9.]*|pypy[0-9.]*)(\.exe)?(\s|$)", re.IGNORECASE)


def looks_like_python(process_name: str | None, cmdline: str | None) -> bool:
    return bool(_PYTHON_RE.search(process_name or "") or _PYTHON_RE.search(cmdline or ""))


def _decode(data: bytes | None) -> str:
    """Decode nvidia-smi output.

    Windows drivers emit the OEM code page (e.g. GBK for Chinese process names),
    so a naive ``text=True`` read raises UnicodeDecodeError inside the reader
    thread and leaves stdout as None. We read bytes and try common encodings.
    """
    if not data:
        return ""
    candidates = ["utf-8", locale.getpreferredencoding(False), "gbk", "gb18030", "latin-1"]
    for encoding in candidates:
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", "replace")


def _to_number(value: str | None) -> float | None:
    if value is None:
        return None
    text = value.strip()
    if text.lower() in _INVALID:
        return None
    match = _UNIT_RE.search(text)
    if not match:
        return None
    try:
        number = float(match.group(1))
    except ValueError:
        return None
    return int(number) if number.is_integer() else number


class NvidiaSmi:
    def __init__(self) -> None:
        settings = get_settings()
        configured = settings.nvidia_smi
        resolved = shutil.which(configured) if configured else None
        self.path = resolved or (configured if configured and os.path.exists(configured) else None)
        self.unavailable_reason: str | None = None
        self._lock = threading.Lock()
        self._driver_cache: dict | None = None
        self._driver_cache_at = 0.0
        self._extra_ok: bool | None = None
        if not self.path:
            self.unavailable_reason = "nvidia-smi not found in PATH"

    # ------------------------------------------------------------------ #
    @property
    def available(self) -> bool:
        return self.path is not None

    def _run(self, args: list[str], timeout: float = 6.0) -> subprocess.CompletedProcess | None:
        if not self.path:
            return None
        try:
            proc = subprocess.run(
                [self.path, *args],
                capture_output=True, text=False, timeout=timeout, check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        return subprocess.CompletedProcess(
            proc.args, proc.returncode, _decode(proc.stdout), _decode(proc.stderr))

    def _csv(self, query: str, fields: list[str], timeout: float = 6.0) -> list[dict] | None:
        proc = self._run(
            [f"--query-gpu={','.join(fields)}" if not query else query,
             "--format=csv,noheader,nounits"],
            timeout=timeout,
        )
        if proc is None or proc.returncode != 0 or not proc.stdout:
            return None
        rows = []
        for line in proc.stdout.strip().splitlines():
            if not line.strip():
                continue
            values = [v.strip() for v in line.split(",")]
            if len(values) < len(fields):
                values += [""] * (len(fields) - len(values))
            rows.append(dict(zip(fields, values)))
        return rows

    # ------------------------------------------------------------------ #
    def driver_info(self, max_age: float = 300.0) -> dict:
        with self._lock:
            now = time.time()
            if self._driver_cache and now - self._driver_cache_at < max_age:
                return self._driver_cache

        info: dict = {"available": False, "reason": self.unavailable_reason}
        proc = self._run(["--query-gpu=driver_version,name", "--format=csv,noheader"])
        if proc and proc.returncode == 0 and proc.stdout:
            first = proc.stdout.strip().splitlines()[0] if proc.stdout.strip() else ""
            info["driverVersion"] = first.split(",")[0].strip() or None
            info["available"] = True
            info["reason"] = None

        banner = self._run(["-q", "-i", "0"], timeout=6.0)
        if banner and banner.returncode == 0:
            match = re.search(r"CUDA Version\s*:\s*([0-9.]+)", banner.stdout)
            if match:
                info["cudaVersion"] = match.group(1)
            match = re.search(r"nvidia-smi\s+([0-9.]+)", banner.stdout)
            if match:
                info["smiVersion"] = match.group(1)

        with self._lock:
            self._driver_cache = info
            self._driver_cache_at = time.time()
        return info

    # ------------------------------------------------------------------ #
    def gpus(self) -> list[dict]:
        if not self.available:
            return []

        fields = list(_CORE_FIELDS)
        if self._extra_ok is not False:
            fields += _EXTRA_FIELDS

        rows = self._csv("", fields)
        if rows is None and self._extra_ok is not False:
            # A driver rejected one of the optional fields, retry with the core set.
            self._extra_ok = False
            rows = self._csv("", _CORE_FIELDS)
        elif rows is not None:
            self._extra_ok = True
        if rows is None:
            return []

        result = []
        for row in rows:
            mem_total = _to_number(row.get("memory.total"))
            mem_used = _to_number(row.get("memory.used"))
            mem_free = _to_number(row.get("memory.free"))
            if mem_free is None and mem_total is not None and mem_used is not None:
                mem_free = mem_total - mem_used
            power_draw = _to_number(row.get("power.draw"))
            power_limit = _to_number(row.get("power.limit"))
            enforced_limit = _to_number(row.get("enforced.power.limit"))
            default_limit = _to_number(row.get("power.default_limit"))
            effective_limit = power_limit or enforced_limit or default_limit

            result.append({
                "index": _to_number(row.get("index")),
                "name": row.get("name") or None,
                "uuid": row.get("uuid") or None,
                "pciBusId": row.get("pci.bus_id") or None,
                "driverVersion": row.get("driver_version") or None,
                "serial": row.get("serial") or None,
                "vbiosVersion": row.get("vbios_version") or None,
                "pstate": row.get("pstate") or None,
                "temperature": _to_number(row.get("temperature.gpu")),
                "memoryTemperature": _to_number(row.get("temperature.memory")),
                "utilization": _to_number(row.get("utilization.gpu")),
                "memoryUtilization": _to_number(row.get("utilization.memory")),
                "encoderUtilization": _to_number(row.get("utilization.encoder")),
                "decoderUtilization": _to_number(row.get("utilization.decoder")),
                "memory": {"total": mem_total, "used": mem_used, "free": mem_free},
                "power": {
                    "draw": power_draw,
                    "limit": power_limit,
                    "defaultLimit": default_limit,
                    "minLimit": _to_number(row.get("power.min_limit")),
                    "maxLimit": _to_number(row.get("power.max_limit")),
                    "enforcedLimit": enforced_limit,
                    "effectiveLimit": effective_limit,
                    "percent": round(power_draw / effective_limit * 100, 1)
                    if power_draw is not None and effective_limit else None,
                },
                "fanSpeed": _to_number(row.get("fan.speed")),
                "clocks": {
                    "graphics": _to_number(row.get("clocks.current.graphics")),
                    "sm": _to_number(row.get("clocks.current.sm")),
                    "memory": _to_number(row.get("clocks.current.memory")),
                    "maxGraphics": _to_number(row.get("clocks.max.graphics")),
                    "maxSm": _to_number(row.get("clocks.max.sm")),
                    "maxMemory": _to_number(row.get("clocks.max.memory")),
                },
                "pcie": {
                    "genCurrent": _to_number(row.get("pcie.link.gen.current")),
                    "genMax": _to_number(row.get("pcie.link.gen.max")),
                    "widthCurrent": _to_number(row.get("pcie.link.width.current")),
                    "widthMax": _to_number(row.get("pcie.link.width.max")),
                },
                "ecc": {
                    "mode": row.get("ecc.mode.current") or None,
                    "corrected": _to_number(row.get("ecc.errors.corrected.volatile.total")),
                    "uncorrected": _to_number(row.get("ecc.errors.uncorrected.volatile.total")),
                },
                "persistenceMode": row.get("persistence_mode") or None,
                "computeMode": row.get("compute_mode") or None,
                "displayMode": row.get("display_mode") or None,
                "displayActive": row.get("display_active") or None,
                "retiredPagesPending": row.get("retired_pages.pending") or None,
                "encoderSessions": _to_number(row.get("encoder.stats.sessionCount")),
                "encoderFps": _to_number(row.get("encoder.stats.averageFps")),
            })
        return result

    # ------------------------------------------------------------------ #
    def processes(self, gpu_index_by_uuid: dict[str, int] | None = None) -> list[dict]:
        if not self.available:
            return []
        rows = self._csv(f"--query-compute-apps={','.join(_APP_FIELDS)}", _APP_FIELDS, timeout=6.0)
        if rows is None:
            return []

        gpu_index_by_uuid = gpu_index_by_uuid or {}
        processes = []
        for row in rows:
            pid = _to_number(row.get("pid"))
            if pid is None:
                continue
            pid = int(pid)
            name = row.get("process_name") or ""
            if name.lower() in _INVALID:
                name = ""
            uuid = row.get("gpu_uuid") or ""

            entry = {
                "pid": pid,
                "gpuUuid": uuid or None,
                "gpuIndex": gpu_index_by_uuid.get(uuid),
                "processName": name,
                "usedMemoryMiB": _to_number(row.get("used_memory")),
                "user": None,
                "cpuPercent": None,
                "memoryRss": None,
                "memoryPercent": None,
                "cmdline": None,
                "status": None,
                "threads": None,
                "createTime": None,
                "running": False,
                "isPython": looks_like_python(name, None),
            }

            try:
                proc = psutil.Process(pid)
                with proc.oneshot():
                    entry["user"] = _safe(proc.username)
                    entry["cpuPercent"] = _round(_safe(proc.cpu_percent, interval=None))
                    entry["memoryPercent"] = _round(_safe(proc.memory_percent))
                    mem = _safe(proc.memory_info)
                    entry["memoryRss"] = mem.rss if mem else None
                    entry["cmdline"] = " ".join(_safe(proc.cmdline, default=[]) or [])[:500] or name
                    entry["status"] = _safe(proc.status)
                    entry["threads"] = _safe(proc.num_threads)
                    entry["createTime"] = _safe(proc.create_time)
                    if not entry["processName"]:
                        entry["processName"] = _safe(proc.name) or f"pid:{pid}"
                    entry["isPython"] = looks_like_python(
                        entry["processName"], entry["cmdline"])
                    entry["running"] = True
            except (psutil.NoSuchProcess, psutil.ZombieProcess, psutil.AccessDenied):
                if not entry["processName"]:
                    entry["processName"] = f"pid:{pid}"

            processes.append(entry)

        processes.sort(key=lambda p: (p["gpuIndex"] is None, p["gpuIndex"] or 0,
                                      -(p["usedMemoryMiB"] or 0), p["pid"]))
        return processes


def _safe(fn, default=None, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except Exception:
        return default


def _round(value, digits: int = 2):
    return round(value, digits) if isinstance(value, (int, float)) else None


# --------------------------------------------------------------------------- #
# Process control
# --------------------------------------------------------------------------- #

def terminate_process(pid: int, force: bool = False, tree: bool = False) -> dict:
    """Stop a process. ``force`` escalates to SIGKILL / taskkill /F."""
    if pid <= 1:
        return {"ok": False, "error": "refusing to signal pid <= 1"}

    settings = get_settings()
    from .runtime_config import get_bool

    if not get_bool("feature.allow_process_control", settings.allow_process_control):
        return {"ok": False, "error": "process control is disabled by the administrator"}

    if os.name == "nt":
        args = ["taskkill", "/PID", str(pid)]
        if tree:
            args.append("/T")
        if force:
            args.append("/F")
        try:
            proc = subprocess.run(args, capture_output=True, text=True, timeout=15, check=False)
        except (OSError, subprocess.SubprocessError) as exc:
            return {"ok": False, "error": f"taskkill failed: {exc}"}
        output = (proc.stdout + proc.stderr).strip()
        return {"ok": proc.returncode == 0, "signal": "KILL" if force else "TERM", "detail": output}

    try:
        target = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return {"ok": False, "error": f"process {pid} does not exist"}
    except psutil.AccessDenied:
        return {"ok": False, "error": f"permission denied for process {pid}"}

    sig = signal.SIGKILL if force else signal.SIGTERM
    try:
        if tree:
            for child in target.children(recursive=True):
                _safe(child.send_signal, None, sig)
        target.send_signal(sig)
    except psutil.NoSuchProcess:
        return {"ok": False, "error": f"process {pid} already exited"}
    except psutil.AccessDenied:
        return {"ok": False, "error": f"permission denied for process {pid}"}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}

    try:
        target.wait(timeout=5 if not force else 2)
        exited = True
    except psutil.TimeoutExpired:
        exited = False
    except psutil.NoSuchProcess:
        exited = True

    result = {"ok": True, "signal": sig.name, "exited": exited,
              "name": _safe(target.name) or str(pid)}
    if not exited and not force:
        result["hint"] = "process is still running, retry with force=true to SIGKILL"
    return result


gpu = NvidiaSmi()
