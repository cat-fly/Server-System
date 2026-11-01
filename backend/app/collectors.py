"""Host metric collectors.

Every function is a pure reader: it returns plain JSON-serialisable dicts and
never raises. Rate based values (network throughput, disk IO, ...) are derived
from the counters of the previous sample, which the caller passes in.
"""

from __future__ import annotations

import os
import platform
import re
import socket
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import psutil

# Filesystems that never represent usable storage capacity.
_PSEUDO_FS = {
    "proc", "sysfs", "devtmpfs", "devpts", "tmpfs", "cgroup", "cgroup2", "overlay",
    "squashfs", "mqueue", "hugetlbfs", "debugfs", "tracefs", "securityfs", "pstore",
    "bpf", "autofs", "binfmt_misc", "configfs", "fusectl", "efivarfs", "rpc_pipefs",
    "nsfs", "fuse.gvfsd-fuse", "fuse.portal", "ramfs", "iso9660", "shm", "none",
}

_SKIP_MOUNT_PREFIXES = ("/proc", "/sys", "/dev", "/run", "/snap", "/boot/efi")


def _safe(fn, default=None, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except Exception:
        return default


def _rate(current: float, previous: float | None, elapsed: float) -> float:
    """Per-second delta, clamped to zero for counter resets."""
    if previous is None or elapsed <= 0:
        return 0.0
    delta = current - previous
    if delta < 0:
        return 0.0
    return delta / elapsed


# --------------------------------------------------------------------------- #
# System
# --------------------------------------------------------------------------- #

_SYSTEM_STATIC_TTL = 300.0
_system_static: dict = {}
_system_static_at = 0.0


def _system_static_info() -> dict:
    global _system_static, _system_static_at
    now = time.time()
    if _system_static and now - _system_static_at < _SYSTEM_STATIC_TTL:
        return _system_static

    uname = platform.uname()
    cpu_model = ""
    try:
        cpuinfo = Path("/proc/cpuinfo")
        if cpuinfo.exists():
            for line in cpuinfo.read_text(errors="ignore").splitlines():
                if line.lower().startswith("model name"):
                    cpu_model = line.split(":", 1)[1].strip()
                    break
    except OSError:
        pass

    freq = _safe(psutil.cpu_freq)
    _system_static = {
        "hostname": socket.gethostname(),
        # getfqdn() can block on DNS - resolve it once, not on every sample.
        "fqdn": _safe(socket.getfqdn, "") or "",
        "os": f"{uname.system} {uname.release}",
        "platform": uname.system,
        "platformDetail": platform.platform(),
        "machine": uname.machine,
        "kernel": uname.release,
        "pythonVersion": platform.python_version(),
        "cpuModel": cpu_model or uname.processor or platform.processor(),
        "cpuCoresLogical": psutil.cpu_count(logical=True) or 0,
        "cpuCoresPhysical": psutil.cpu_count(logical=False) or 0,
        "cpuFreqMin": round(freq.min, 1) if freq and freq.min else None,
        "cpuFreqMax": round(freq.max, 1) if freq and freq.max else None,
        "bootTime": _safe(psutil.boot_time, 0) or 0,
    }
    _system_static_at = now
    return _system_static


def collect_system() -> dict:
    info = dict(_system_static_info())
    boot = info.get("bootTime") or 0
    freq = _safe(psutil.cpu_freq)
    try:
        loadavg = [round(x, 2) for x in os.getloadavg()]
    except (OSError, AttributeError):
        loadavg = None

    users = [
        {"name": u.name, "terminal": u.terminal, "host": u.host, "started": u.started}
        for u in (_safe(psutil.users, []) or [])
    ]

    info.update({
        "cpuFreqCurrent": round(freq.current, 1) if freq else None,
        "loadAverage": loadavg,
        "uptimeSeconds": max(0.0, time.time() - boot) if boot else 0.0,
        "now": datetime.now(timezone.utc).timestamp(),
        "users": users,
        "pidCount": len(_safe(psutil.pids, []) or []),
    })
    return info


# --------------------------------------------------------------------------- #
# CPU
# --------------------------------------------------------------------------- #

def collect_cpu(prev: dict | None, elapsed: float) -> dict:
    total = _safe(psutil.cpu_percent, 0.0, interval=None)
    per_cpu = _safe(psutil.cpu_percent, [], interval=None, percpu=True) or []
    times = _safe(psutil.cpu_times_percent, None, interval=None)
    stats = _safe(psutil.cpu_stats)
    freq = _safe(psutil.cpu_freq, None, percpu=False)
    freq_per = _safe(psutil.cpu_freq, None, percpu=True) or []

    breakdown = {}
    if times is not None:
        breakdown = {k: round(getattr(times, k, 0.0), 2) for k in
                     ("user", "system", "idle", "iowait", "irq", "softirq", "steal", "nice")
                     if hasattr(times, k)}

    prev_stats = (prev or {}).get("stats")
    counters = {}
    if stats is not None:
        counters = {
            "ctxSwitches": round(_rate(stats.ctx_switches, _g(prev_stats, "ctx_switches"), elapsed), 1),
            "interrupts": round(_rate(stats.interrupts, _g(prev_stats, "interrupts"), elapsed), 1),
            "softInterrupts": round(_rate(stats.soft_interrupts, _g(prev_stats, "soft_interrupts"), elapsed), 1),
            "syscalls": round(_rate(getattr(stats, "syscalls", 0), _g(prev_stats, "syscalls"), elapsed), 1),
            "_raw": {
                "ctx_switches": stats.ctx_switches,
                "interrupts": stats.interrupts,
                "soft_interrupts": stats.soft_interrupts,
                "syscalls": getattr(stats, "syscalls", 0),
            },
        }

    return {
        "percent": round(total, 2),
        "perCpu": [round(p, 2) for p in per_cpu],
        "breakdown": breakdown,
        "freq": {
            "current": round(freq.current, 1) if freq else None,
            "min": round(freq.min, 1) if freq and freq.min else None,
            "max": round(freq.max, 1) if freq and freq.max else None,
        },
        "freqPerCpu": [round(f.current, 1) for f in freq_per if f],
        "counters": counters,
        "sample": {"stats": _asdict(stats)},
    }


def _g(obj, key, default=None):
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _asdict(obj):
    """psutil returns namedtuples; keep them as plain dicts between samples."""
    if obj is None:
        return None
    if hasattr(obj, "_asdict"):
        return obj._asdict()
    if isinstance(obj, dict):
        return obj
    return getattr(obj, "__dict__", None)


# --------------------------------------------------------------------------- #
# Memory
# --------------------------------------------------------------------------- #

def collect_memory(prev: dict | None, elapsed: float) -> dict:
    vm = _safe(psutil.virtual_memory)
    sw = _safe(psutil.swap_memory)
    prev_swap = (prev or {}).get("swap")

    def _mb(value):
        return round(value / 1024 / 1024, 1) if value is not None else None

    virtual = {}
    if vm is not None:
        virtual = {
            "total": vm.total,
            "available": vm.available,
            "used": vm.used,
            "free": getattr(vm, "free", vm.total - vm.used),
            "percent": round(vm.percent, 2),
            "active": _mb(getattr(vm, "active", None)),
            "inactive": _mb(getattr(vm, "inactive", None)),
            "buffers": _mb(getattr(vm, "buffers", None)),
            "cached": _mb(getattr(vm, "cached", None)),
            "shared": _mb(getattr(vm, "shared", None)),
            "slab": _mb(getattr(vm, "slab", None)),
            "totalMB": _mb(vm.total),
            "usedMB": _mb(vm.used),
            "availableMB": _mb(vm.available),
        }

    swap = {}
    if sw is not None:
        swap = {
            "total": sw.total,
            "used": sw.used,
            "free": sw.free,
            "percent": round(sw.percent, 2),
            "totalMB": _mb(sw.total),
            "usedMB": _mb(sw.used),
            "sinRate": round(_rate(sw.sin, _g(prev_swap, "sin"), elapsed), 1),
            "soutRate": round(_rate(sw.sout, _g(prev_swap, "sout"), elapsed), 1),
            "_raw": {"sin": sw.sin, "sout": sw.sout},
        }

    return {"virtual": virtual, "swap": swap, "sample": {"swap": _asdict(sw)}}


# --------------------------------------------------------------------------- #
# Disk
# --------------------------------------------------------------------------- #

def _host_partitions(host_root: str | None) -> list[dict]:
    if not host_root:
        return []
    mounts_file = Path(host_root) / "proc" / "mounts"
    if not mounts_file.exists():
        return []
    seen: set[tuple[str, str]] = set()
    result: list[dict] = []
    try:
        lines = mounts_file.read_text(errors="ignore").splitlines()
    except OSError:
        return []

    for line in lines:
        parts = line.split()
        if len(parts) < 3:
            continue
        device, mountpoint, fstype = parts[0], parts[1], parts[2]
        mountpoint = mountpoint.replace("\\040", " ").replace("\\011", "\t")
        if fstype in _PSEUDO_FS or mountpoint.startswith(_SKIP_MOUNT_PREFIXES):
            continue
        if not device.startswith("/") and ":" not in device:
            continue
        key = (device, mountpoint)
        if key in seen:
            continue
        seen.add(key)
        target = Path(host_root + mountpoint)
        if not target.is_dir():
            continue
        usage = _safe(psutil.disk_usage, None, str(target))
        if usage is None:
            continue
        result.append({
            "device": device,
            "mountpoint": mountpoint,
            "fstype": fstype,
            "total": usage.total,
            "used": usage.used,
            "free": usage.free,
            "percent": round(usage.percent, 2),
            "opts": "",
        })

    # A device can be bind-mounted several times; keep the shortest mount point.
    by_device: dict[str, dict] = {}
    for item in result:
        current = by_device.get(item["device"])
        if current is None or len(item["mountpoint"]) < len(current["mountpoint"]):
            by_device[item["device"]] = item
    return sorted(by_device.values(), key=lambda i: i["mountpoint"])


def collect_disk(prev: dict | None, elapsed: float, host_root: str | None) -> dict:
    partitions = _host_partitions(host_root)
    if not partitions:
        partitions = []
        for p in _safe(psutil.disk_partitions, [], all=False) or []:
            if p.fstype in _PSEUDO_FS:
                continue
            usage = _safe(psutil.disk_usage, None, p.mountpoint)
            if usage is None:
                continue
            partitions.append({
                "device": p.device,
                "mountpoint": p.mountpoint,
                "fstype": p.fstype,
                "opts": p.opts,
                "total": usage.total,
                "used": usage.used,
                "free": usage.free,
                "percent": round(usage.percent, 2),
            })

    io_counters = _safe(psutil.disk_io_counters, None, perdisk=True) or {}
    prev_io = (prev or {}).get("io") or {}
    devices = []
    read_total = write_total = 0.0
    for name, io in sorted(io_counters.items()):
        p = prev_io.get(name)
        read_rate = _rate(io.read_bytes, _g(p, "read_bytes"), elapsed)
        write_rate = _rate(io.write_bytes, _g(p, "write_bytes"), elapsed)
        read_total += read_rate
        write_total += write_rate
        devices.append({
            "name": name,
            "readRate": round(read_rate, 1),
            "writeRate": round(write_rate, 1),
            "readOpsRate": round(_rate(io.read_count, _g(p, "read_count"), elapsed), 1),
            "writeOpsRate": round(_rate(io.write_count, _g(p, "write_count"), elapsed), 1),
            "readBytesTotal": io.read_bytes,
            "writeBytesTotal": io.write_bytes,
            "ioTimeTotal": getattr(io, "io_time", 0),
        })

    return {
        "partitions": partitions,
        "devices": devices,
        "readRate": round(read_total, 1),
        "writeRate": round(write_total, 1),
        "sample": {"io": {k: _asdict(v) for k, v in io_counters.items()}},
    }


# --------------------------------------------------------------------------- #
# Network
# --------------------------------------------------------------------------- #

# /proc/net/tcp* socket state codes.
_TCP_STATES = {
    "01": "ESTABLISHED", "02": "SYN_SENT", "03": "SYN_RECV", "04": "FIN_WAIT1",
    "05": "FIN_WAIT2", "06": "TIME_WAIT", "07": "CLOSE", "08": "CLOSE_WAIT",
    "09": "LAST_ACK", "0A": "LISTEN", "0B": "CLOSING",
}


def _read_text(path: Path) -> str | None:
    try:
        return path.read_text(errors="ignore")
    except OSError:
        return None


def _host_net_counters(host_root: str) -> dict[str, dict] | None:
    """Parse {host}/proc/net/dev.

    /proc/net/dev belongs to the network namespace of the procfs mount, so a
    bind-mounted host /proc yields host traffic counters even when the container
    runs in its own netns.
    """
    text = _read_text(Path(host_root) / "proc" / "net" / "dev")
    if not text:
        return None
    counters: dict[str, dict] = {}
    for line in text.splitlines()[2:]:
        name, _, rest = line.partition(":")
        name = name.strip()
        if not name or not rest:
            continue
        fields = rest.split()
        if len(fields) < 16:
            continue
        try:
            counters[name] = {
                "bytes_recv": int(fields[0]),
                "packets_recv": int(fields[1]),
                "errin": int(fields[2]),
                "dropin": int(fields[3]),
                "bytes_sent": int(fields[8]),
                "packets_sent": int(fields[9]),
                "errout": int(fields[10]),
                "dropout": int(fields[11]),
            }
        except ValueError:
            continue
    return counters or None


def _host_nic_attrs(host_root: str, name: str) -> dict:
    base = Path(host_root) / "sys" / "class" / "net" / name
    attrs: dict = {"isUp": None, "speed": None, "mtu": None, "addresses": []}
    operstate = (_read_text(base / "operstate") or "").strip()
    carrier = (_read_text(base / "carrier") or "").strip()
    if operstate or carrier:
        attrs["isUp"] = carrier == "1" or operstate == "up"
    mtu = _read_int(base / "mtu")
    if mtu:
        attrs["mtu"] = mtu
    speed = _read_int(base / "speed")
    if speed and speed > 0:
        attrs["speed"] = speed
    mac = (_read_text(base / "address") or "").strip()
    if mac and mac != "00:00:00:00:00:00":
        attrs["addresses"].append({"family": "MAC", "address": mac, "netmask": None})
    return attrs


def _host_connection_states(host_root: str) -> tuple[dict[str, int], int] | None:
    base = Path(host_root) / "proc" / "net"
    states: dict[str, int] = {}
    total = 0
    found = False
    for name in ("tcp", "tcp6", "udp", "udp6"):
        text = _read_text(base / name)
        if not text:
            continue
        found = True
        for line in text.splitlines()[1:]:
            fields = line.split()
            if len(fields) < 4:
                continue
            state = _TCP_STATES.get(fields[3].upper(), "OTHER")
            states[state] = states.get(state, 0) + 1
            total += 1
    return (states, total) if found else None


def collect_network(prev: dict | None, elapsed: float, host_root: str | None = None) -> dict:
    prev_nic = (prev or {}).get("nic") or {}
    counters: dict[str, dict] | None = None
    from_host = False

    if host_root:
        counters = _host_net_counters(host_root)
        from_host = counters is not None
    if counters is None:
        raw = _safe(psutil.net_io_counters, None, pernic=True) or {}
        counters = {k: _asdict(v) for k, v in raw.items()}

    addrs = {} if from_host else (_safe(psutil.net_if_addrs, {}) or {})
    stats = {} if from_host else (_safe(psutil.net_if_stats, {}) or {})

    interfaces = []
    sent_total = recv_total = 0.0
    for name in sorted(counters):
        c = counters[name]
        p = prev_nic.get(name)
        send_rate = _rate(c["bytes_sent"], _g(p, "bytes_sent"), elapsed)
        recv_rate = _rate(c["bytes_recv"], _g(p, "bytes_recv"), elapsed)
        sent_total += send_rate
        recv_total += recv_rate

        if from_host:
            attrs = _host_nic_attrs(host_root or "", name)
            is_up, speed, mtu, ips = attrs["isUp"], attrs["speed"], attrs["mtu"], attrs["addresses"]
        else:
            st = stats.get(name)
            is_up = bool(st.isup) if st else None
            speed = st.speed if st and st.speed and st.speed < 10 ** 7 else None
            mtu = st.mtu if st else None
            ips = []
            for a in addrs.get(name, []):
                family = "IPv4"
                if a.family == socket.AF_INET6:
                    family = "IPv6"
                elif getattr(socket, "AF_PACKET", None) is not None and a.family == socket.AF_PACKET:
                    family = "MAC"
                ips.append({"family": family, "address": a.address, "netmask": a.netmask})

        interfaces.append({
            "name": name,
            "isUp": is_up,
            "speed": speed,
            "mtu": mtu,
            "addresses": ips,
            "sendRate": round(send_rate, 1),
            "recvRate": round(recv_rate, 1),
            "packetsSentRate": round(_rate(c["packets_sent"], _g(p, "packets_sent"), elapsed), 1),
            "packetsRecvRate": round(_rate(c["packets_recv"], _g(p, "packets_recv"), elapsed), 1),
            "errin": c["errin"],
            "errout": c["errout"],
            "dropin": c["dropin"],
            "dropout": c["dropout"],
            "bytesSentTotal": c["bytes_sent"],
            "bytesRecvTotal": c["bytes_recv"],
        })

    host_states = _host_connection_states(host_root) if host_root else None
    if host_states is not None:
        conn_states, conn_total = host_states
    else:
        conn_states = {}
        conns = _safe(psutil.net_connections, [], kind="inet") or []
        for conn in conns:
            status = conn.status or "NONE"
            conn_states[status] = conn_states.get(status, 0) + 1
        conn_total = len(conns)

    return {
        "interfaces": interfaces,
        "sendRate": round(sent_total, 1),
        "recvRate": round(recv_total, 1),
        "connections": conn_states,
        "connectionTotal": conn_total,
        "listeningPorts": conn_states.get("LISTEN", 0),
        "source": "host" if from_host else "container",
        "sample": {"nic": counters},
    }


# --------------------------------------------------------------------------- #
# Temperatures / fans
# --------------------------------------------------------------------------- #

def _read_hwmon(host_root: str) -> tuple[list[dict], list[dict]]:
    temps: list[dict] = []
    fans: list[dict] = []
    base = Path(host_root) / "sys" / "class" / "hwmon"
    if not base.is_dir():
        return temps, fans

    for chip in sorted(base.iterdir()):
        try:
            chip = chip.resolve() if chip.is_symlink() else chip
            chip_name = (chip / "name").read_text(errors="ignore").strip()
        except OSError:
            continue

        for entry in sorted(chip.glob("temp*_input")):
            idx = entry.name[4:-6]
            raw = _read_int(entry)
            if raw is None:
                continue
            label = None
            label_file = chip / f"temp{idx}_label"
            if label_file.exists():
                label = _safe(label_file.read_text, "", errors="ignore").strip() or None
            crit = _read_int(chip / f"temp{idx}_crit")
            temps.append({
                "chip": chip_name or chip.name,
                "label": label or f"temp{idx}",
                "value": round(raw / 1000.0, 1),
                "critical": round(crit / 1000.0, 1) if crit else None,
                "source": "hwmon",
            })

        for entry in sorted(chip.glob("fan*_input")):
            idx = entry.name[3:-6]
            raw = _read_int(entry)
            if raw is None:
                continue
            fans.append({
                "chip": chip_name or chip.name,
                "label": f"fan{idx}",
                "rpm": raw,
            })
    return temps, fans


def _read_int(path: Path) -> int | None:
    try:
        return int(path.read_text(errors="ignore").strip())
    except (OSError, ValueError):
        return None


def _sensor_map(name: str) -> dict:
    """psutil only exposes sensor APIs on Linux; on Windows they are absent."""
    fn = getattr(psutil, name, None)
    if fn is None:
        return {}
    return _safe(fn, {}) or {}


# GPU sensors belong to the GPU dashboard; the server dashboard only reports
# server hardware temperatures.
_GPU_SENSOR_RE = re.compile(r"gpu|nvidia|amdgpu|nouveau|radeon", re.IGNORECASE)


def collect_temperatures(host_root: str | None) -> dict:
    temps: list[dict] = []
    fans: list[dict] = []

    if host_root:
        temps, fans = _read_hwmon(host_root)

    if not temps:
        for chip, entries in _sensor_map("sensors_temperatures").items():
            for e in entries:
                temps.append({
                    "chip": chip,
                    "label": e.label or "sensor",
                    "value": round(e.current, 1),
                    "critical": round(e.critical, 1) if e.critical else None,
                    "high": round(e.high, 1) if getattr(e, "high", None) else None,
                    "source": "psutil",
                })

    if not fans:
        for chip, entries in _sensor_map("sensors_fans").items():
            for e in entries:
                fans.append({"chip": chip, "label": e.label or "fan", "rpm": e.current})

    for t in _sensor_map("cpu_temperatures").values():
        if getattr(t, "current", None):
            temps.append({
                "chip": "cpu",
                "label": t.label or "CPU",
                "value": round(t.current, 1),
                "critical": round(t.critical, 1) if getattr(t, "critical", None) else None,
                "high": round(t.high, 1) if getattr(t, "high", None) else None,
                "source": "psutil",
            })

    temps = [t for t in temps if not _GPU_SENSOR_RE.search(f"{t['chip']} {t['label']}")]
    fans = [f for f in fans if not _GPU_SENSOR_RE.search(f"{f['chip']} {f['label']}")]

    cpu_temp = None
    preferred = ("coretemp", "cpu_thermal", "k10temp", "zenpower", "cpu-thermal", "acpitz")
    for chip in preferred:
        for t in temps:
            if chip in t["chip"].lower():
                cpu_temp = t["value"]
                break
        if cpu_temp is not None:
            break
    if cpu_temp is None and temps:
        cpu_temp = max((t["value"] for t in temps if t["value"] is not None), default=None)

    return {
        "sensors": temps,
        "fans": fans,
        "cpu": cpu_temp,
        "available": bool(temps),
    }


# --------------------------------------------------------------------------- #
# Processes
# --------------------------------------------------------------------------- #

def _rss(proc: psutil.Process) -> int:
    return proc.memory_info().rss


# On Windows psutil implements status() by walking the system-wide thread
# snapshot and num_threads() needs its own handle open: together they cost more
# than every other field combined (~6ms vs ~3ms per process). Linux reads both
# from /proc/<pid>/stat for free, so only skip them where they are expensive.
_COLLECT_PROCESS_DETAILS = os.name != "nt"


class ProcessTable:
    """Full process scan, optimised for repeated sampling.

    Two things make a naive psutil scan expensive: ``username()`` performs a
    token open plus ``LookupAccountSid`` (which can block on domain lookups) and
    ``cmdline()`` reads the target's PEB. Both are immutable for the lifetime of
    a process, so they are resolved once per PID and cached. Handles are kept
    alive between scans so ``cpu_percent()`` has a baseline.
    """

    def __init__(self) -> None:
        self._procs: dict[int, psutil.Process] = {}
        self._static: dict[int, dict] = {}
        self._lock = threading.Lock()
        self.details_available = _COLLECT_PROCESS_DETAILS

    def scan(self) -> list[dict]:
        """Returns one row per visible process, unsorted."""
        with self._lock:
            return self._scan()

    def _scan(self) -> list[dict]:
        pids = _safe(psutil.pids, []) or []
        alive = set(pids)
        vm = _safe(psutil.virtual_memory)
        total_mem = vm.total if vm else 0
        details = _COLLECT_PROCESS_DETAILS
        rows: list[dict] = []

        for pid in pids:
            proc = self._procs.get(pid)
            if proc is None:
                try:
                    proc = psutil.Process(pid)
                except (psutil.NoSuchProcess, psutil.ZombieProcess, psutil.AccessDenied):
                    continue
                self._procs[pid] = proc

            try:
                with proc.oneshot():
                    static = self._static.get(pid)
                    if static is None:
                        static = {
                            "name": _safe(proc.name, "?") or "?",
                            "username": _safe(proc.username, None) or "—",
                            "exe": _safe(proc.exe, "") or "",
                            "cmdline": " ".join(_safe(proc.cmdline, []) or [])[:400],
                            "createTime": _safe(proc.create_time, 0) or 0,
                        }
                        self._static[pid] = static

                    rss = _safe(_rss, 0, proc)
                    rows.append({
                        **static,
                        "pid": pid,
                        "status": _safe(proc.status, "?") if details else None,
                        "cpuPercent": round(_safe(proc.cpu_percent, 0.0, interval=None) or 0.0, 2),
                        "memoryRss": rss,
                        "memoryPercent": round(rss / total_mem * 100, 3) if total_mem else 0.0,
                        "numThreads": _safe(proc.num_threads, 0) if details else None,
                    })
            except (psutil.NoSuchProcess, psutil.ZombieProcess):
                self._procs.pop(pid, None)
                self._static.pop(pid, None)
            except psutil.AccessDenied:
                # Keep whatever we could read; a denied field must not drop the row.
                rows.append({
                    **self._static.get(pid, {"name": "?", "username": "—", "exe": "",
                                             "cmdline": "", "createTime": 0}),
                    "pid": pid, "status": None, "cpuPercent": 0.0, "memoryRss": 0,
                    "memoryPercent": 0.0, "numThreads": None,
                })

        for pid in set(self._procs) - alive:
            self._procs.pop(pid, None)
            self._static.pop(pid, None)

        return rows

    def prime(self) -> None:
        """The first cpu_percent() call always returns 0.0 - warm the handles up."""
        with self._lock:
            for pid in _safe(psutil.pids, []) or []:
                if pid in self._procs:
                    continue
                try:
                    proc = psutil.Process(pid)
                    proc.cpu_percent(interval=None)
                    self._procs[pid] = proc
                except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                    continue


def sort_processes(rows: list[dict], sort_by: str = "cpu", limit: int | None = None) -> list[dict]:
    key = "memoryRss" if sort_by == "memory" else "cpuPercent"
    ordered = sorted(rows, key=lambda r: r.get(key) or 0, reverse=True)
    return ordered[:limit] if limit else ordered


def count_by_status(rows: list[dict]) -> dict:
    counts: dict[str, int] = {}
    for row in rows:
        status = row.get("status") or "unknown"
        counts[status] = counts.get(status, 0) + 1
    return counts
