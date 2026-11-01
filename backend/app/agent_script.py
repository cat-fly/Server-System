"""Self-contained remote collector uploaded to managed servers over SSH.

Only the Python standard library is used so it works on a bare Linux host.
The central server runs it as ``python3 /tmp/ssm-agent.py <mode>`` and parses
the JSON written to stdout.
"""

AGENT_SCRIPT = r'''#!/usr/bin/env python3
# agent-version: v3
import argparse
import json
import os
import pwd
import re
import signal
import socket
import subprocess
import sys
import time

STATE_FILE = "/tmp/.ssm-agent-state.json"
LOCK_FILE = "/tmp/.ssm-agent.lock"
INVALID = {"", "[n/a]", "n/a", "[not supported]", "[insufficient permissions]", "not permitted", "none"}
UNIT_RE = re.compile(r"(-?\d+(?:\.\d+)?)")
PY_RE = re.compile(r"(^|[/\\\s])(python[0-9.]*|pypy[0-9.]*)(\.exe)?(\s|$)", re.I)
PSEUDO_FS = {
    "tmpfs", "devtmpfs", "squashfs", "overlay", "proc", "sysfs", "cgroup", "cgroup2",
    "devpts", "mqueue", "debugfs", "tracefs", "securityfs", "pstore", "bpf", "autofs",
    "fusectl", "configfs", "hugetlbfs", "nsfs", "rpc_pipefs", "ramfs", "efivarfs",
}
HZ = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
PAGE = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096


def read(path, default=""):
    try:
        with open(path, "r", errors="replace") as handle:
            return handle.read()
    except OSError:
        return default


def number(text):
    if text is None:
        return None
    text = str(text).strip()
    if text.lower() in INVALID:
        return None
    match = UNIT_RE.search(text)
    if not match:
        return None
    try:
        value = float(match.group(1))
    except ValueError:
        return None
    return int(value) if value.is_integer() else value


def run(args, timeout=8):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout, errors="replace")
        return proc.returncode, proc.stdout or "", proc.stderr or ""
    except Exception as exc:  # noqa: BLE001 - agent must never crash on a missing binary
        return 1, "", str(exc)


def load_state():
    try:
        with open(STATE_FILE, "r") as handle:
            return json.load(handle)
    except Exception:  # noqa: BLE001
        return {}


def save_state(data):
    try:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w") as handle:
            json.dump(data, handle)
        os.replace(tmp, STATE_FILE)
    except OSError:
        pass


class Lock:
    def __enter__(self):
        self.handle = None
        try:
            import fcntl
            self.handle = open(LOCK_FILE, "a+")
            fcntl.flock(self.handle, fcntl.LOCK_EX)
        except Exception:  # noqa: BLE001
            self.handle = None
        return self

    def __exit__(self, *_exc):
        try:
            if self.handle:
                self.handle.close()
        except Exception:  # noqa: BLE001
            pass


# --------------------------------------------------------------------------- #
# CPU / memory / disk / network
# --------------------------------------------------------------------------- #
def read_cpu_times():
    total = None
    per_cpu = []
    for line in read("/proc/stat").splitlines():
        if line.startswith("cpu "):
            total = [int(value) for value in line.split()[1:]]
        elif re.match(r"cpu\d+\s", line):
            per_cpu.append([int(value) for value in line.split()[1:]])
    return total or [0] * 8, per_cpu


def percent(cur, old):
    if not old or len(old) < 4:
        return 0.0
    delta = [max(0, a - b) for a, b in zip(cur, old)]
    idle = delta[3] + (delta[4] if len(delta) > 4 else 0)
    whole = sum(delta[:8])
    return round(100.0 * (whole - idle) / whole, 1) if whole else 0.0


def cpu_section(state):
    total, per_cpu = read_cpu_times()
    prev = state.get("cpu") or {}
    prev_total = prev.get("total")
    prev_per = prev.get("per") or []
    delta = [max(0, a - b) for a, b in zip(total, prev_total)] if prev_total else [0] * len(total)
    whole = sum(delta[:8]) or 1
    breakdown = {
        "user": round(100.0 * delta[0] / whole, 1),
        "nice": round(100.0 * delta[1] / whole, 1),
        "system": round(100.0 * delta[2] / whole, 1),
        "idle": round(100.0 * delta[3] / whole, 1),
        "iowait": round(100.0 * (delta[4] if len(delta) > 4 else 0) / whole, 1),
        "irq": round(100.0 * (delta[5] if len(delta) > 5 else 0) / whole, 1),
        "softirq": round(100.0 * (delta[6] if len(delta) > 6 else 0) / whole, 1),
        "steal": round(100.0 * (delta[7] if len(delta) > 7 else 0) / whole, 1),
    }
    frequencies = [float(value) for value in re.findall(r"cpu MHz\s*:\s*([0-9.]+)", read("/proc/cpuinfo"))]
    freq_current = round(sum(frequencies) / len(frequencies)) if frequencies else None
    freq_per_cpu = [round(value) for value in frequencies]
    min_khz = number(read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_min_freq").strip() or None)
    max_khz = number(read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq").strip() or None)

    stat = read("/proc/stat").splitlines()
    counters = {"ctxSwitches": 0, "interrupts": 0, "softInterrupts": 0, "syscalls": 0}
    for line in stat:
        if line.startswith("ctxt "):
            counters["ctxSwitches"] = int(number(line.split()[1]) or 0)
        elif line.startswith("intr "):
            counters["interrupts"] = int(number(line.split()[1]) or 0)
        elif line.startswith("softirq "):
            counters["softInterrupts"] = int(number(line.split()[1]) or 0)

    state["cpu"] = {"total": total, "per": per_cpu}
    return {
        "percent": percent(total, prev_total),
        "perCpu": [percent(cur, prev_per[i] if i < len(prev_per) else None) for i, cur in enumerate(per_cpu)],
        "breakdown": breakdown,
        "freq": {
            "current": freq_current,
            "min": round(min_khz / 1000) if min_khz else None,
            "max": round(max_khz / 1000) if max_khz else None,
        },
        "freqPerCpu": freq_per_cpu,
        "counters": counters,
    }


def memory_section(state):
    info = {}
    for line in read("/proc/meminfo").splitlines():
        key, _, rest = line.partition(":")
        value = rest.strip().split(" ")[0] if rest.strip() else "0"
        try:
            info[key] = int(value)
        except ValueError:
            info[key] = 0
    kb = 1024.0
    total = info.get("MemTotal", 0)
    free = info.get("MemFree", 0)
    available = info.get("MemAvailable", free + info.get("Buffers", 0) + info.get("Cached", 0))
    buffers = info.get("Buffers")
    cached = info.get("Cached", 0) + info.get("SReclaimable", 0)
    swap_total = info.get("SwapTotal", 0)
    swap_free = info.get("SwapFree", 0)
    swap_used = max(0, swap_total - swap_free)

    vm = {}
    for line in read("/proc/vmstat").splitlines():
        key, _, value = line.partition(" ")
        if key in {"pswpin", "pswpout"}:
            vm[key] = int(number(value) or 0)
    prev = state.get("vmstat") or {}
    interval = max(0.05, time.time() - (state.get("ts") or time.time()))
    sin_rate = (max(0, vm.get("pswpin", 0) - prev.get("pswpin", 0)) * PAGE) / interval
    sout_rate = (max(0, vm.get("pswpout", 0) - prev.get("pswpout", 0)) * PAGE) / interval
    state["vmstat"] = vm

    return {
        "virtual": {
            "total": total * 1024,
            "available": available * 1024,
            "used": max(0, total - available) * 1024,
            "free": free * 1024,
            "percent": round(100.0 * max(0, total - available) / total, 1) if total else 0.0,
            "active": info.get("Active", 0) * 1024 if info.get("Active") else None,
            "inactive": info.get("Inactive", 0) * 1024 if info.get("Inactive") else None,
            "buffers": buffers * 1024 if buffers is not None else None,
            "cached": cached * 1024 if cached else None,
            "shared": info.get("Shmem", 0) * 1024 if info.get("Shmem") else None,
            "slab": info.get("Slab", 0) * 1024 if info.get("Slab") else None,
            "totalMB": round(total / kb, 1),
            "usedMB": round(max(0, total - available) / kb, 1),
            "availableMB": round(available / kb, 1),
        },
        "swap": {
            "total": swap_total * 1024,
            "used": swap_used * 1024,
            "free": swap_free * 1024,
            "percent": round(100.0 * swap_used / swap_total, 1) if swap_total else 0.0,
            "totalMB": round(swap_total / kb, 1),
            "usedMB": round(swap_used / kb, 1),
            "sinRate": round(sin_rate),
            "soutRate": round(sout_rate),
        },
    }


def disk_section(state):
    partitions = []
    for line in read("/proc/mounts").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        device, mountpoint, fstype, opts = parts[0], parts[1], parts[2], parts[3]
        if fstype in PSEUDO_FS or not mountpoint.startswith("/"):
            continue
        try:
            stats = os.statvfs(mountpoint)
        except OSError:
            continue
        total = stats.f_blocks * stats.f_frsize
        free = stats.f_bfree * stats.f_frsize
        available = stats.f_bavail * stats.f_frsize
        used = total - free
        if total <= 0:
            continue
        partitions.append({
            "device": device,
            "mountpoint": mountpoint,
            "fstype": fstype,
            "opts": opts,
            "total": total,
            "used": used,
            "free": available,
            "percent": round(100.0 * used / total, 1),
        })

    devices = []
    read_bytes = 0
    write_bytes = 0
    prev = state.get("disk") or {}
    interval = max(0.05, time.time() - (state.get("ts") or time.time()))
    for line in read("/proc/diskstats").splitlines():
        parts = line.split()
        if len(parts) < 14:
            continue
        name = parts[2]
        if name.startswith(("loop", "ram", "dm-", "zram")):
            continue
        try:
            sectors_read = int(parts[5])
            sectors_write = int(parts[9])
            io_time = int(parts[12])
        except ValueError:
            continue
        old = prev.get(name) or {}
        rx = max(0, sectors_read - old["read"]) * 512 if old else 0
        wx = max(0, sectors_write - old["write"]) * 512 if old else 0
        read_bytes += rx
        write_bytes += wx
        devices.append({
            "name": name,
            "readRate": round(rx / interval),
            "writeRate": round(wx / interval),
            "readOpsRate": 0,
            "writeOpsRate": 0,
            "readBytesTotal": sectors_read * 512,
            "writeBytesTotal": sectors_write * 512,
            "ioTimeTotal": io_time,
        })
    state["disk"] = {
        item["name"]: {
            "read": int(item["readBytesTotal"] / 512),
            "write": int(item["writeBytesTotal"] / 512),
        }
        for item in devices
    }
    return {
        "partitions": partitions,
        "devices": devices,
        "readRate": round(read_bytes / interval),
        "writeRate": round(write_bytes / interval),
    }


def network_section(state):
    addresses = {}
    for family, flag in (("IPv4", "-4"), ("IPv6", "-6")):
        code, out, _ = run(["ip", flag, "-o", "addr", "show"])
        if code != 0:
            continue
        for line in out.splitlines():
            match = re.match(r"\d+:\s+([^:\s]+)\s+inet6?\s+([0-9a-fA-F:.]+)/(\d+)", line)
            if not match:
                continue
            name, address, prefix = match.groups()
            addresses.setdefault(name, []).append({
                "family": family,
                "address": address,
                "netmask": "/" + prefix,
            })

    interfaces = []
    net_state = {}
    totals = [0, 0]
    prev = state.get("net") or {}
    interval = max(0.05, time.time() - (state.get("ts") or time.time()))
    for line in read("/proc/net/dev").splitlines()[2:]:
        name, _, data = line.partition(":")
        name = name.strip()
        if not name:
            continue
        values = data.split()
        if len(values) < 16:
            continue
        try:
            rx_bytes, rx_packets, rx_errs, rx_drop = int(values[0]), int(values[1]), int(values[2]), int(values[3])
            tx_bytes, tx_packets, tx_errs, tx_drop = int(values[8]), int(values[9]), int(values[10]), int(values[11])
        except ValueError:
            continue
        old = prev.get(name) or {}
        if old:
            rx_rate = max(0, rx_bytes - old.get("rx", 0)) / interval
            tx_rate = max(0, tx_bytes - old.get("tx", 0)) / interval
            rx_packets_rate = max(0, rx_packets - old.get("rxp", 0)) / interval
            tx_packets_rate = max(0, tx_packets - old.get("txp", 0)) / interval
        else:
            # First sample of this interface: no baseline to diff against.
            rx_rate = tx_rate = rx_packets_rate = tx_packets_rate = 0.0
        totals[0] += rx_rate
        totals[1] += tx_rate
        net_state[name] = {"rx": rx_bytes, "tx": tx_bytes, "rxp": rx_packets, "txp": tx_packets}
        try:
            speed = int(number(read("/sys/class/net/%s/speed" % name).strip() or 0) or 0)
        except ValueError:
            speed = 0
        interfaces.append({
            "name": name,
            "isUp": read("/sys/class/net/%s/operstate" % name).strip() == "up",
            "speed": speed if speed > 0 else None,
            "mtu": number(read("/sys/class/net/%s/mtu" % name).strip() or None),
            "addresses": addresses.get(name, []),
            "sendRate": round(tx_rate),
            "recvRate": round(rx_rate),
            "packetsSentRate": round(tx_packets_rate),
            "packetsRecvRate": round(rx_packets_rate),
            "errin": rx_errs,
            "errout": tx_errs,
            "dropin": rx_drop,
            "dropout": tx_drop,
            "bytesSentTotal": tx_bytes,
            "bytesRecvTotal": rx_bytes,
        })
    state["net"] = net_state
    connections = {}
    total_connections = 0
    listening = 0
    states = {
        "01": "ESTABLISHED", "02": "SYN_SENT", "03": "SYN_RECV", "04": "FIN_WAIT1",
        "05": "FIN_WAIT2", "06": "TIME_WAIT", "07": "CLOSE", "08": "CLOSE_WAIT",
        "09": "LAST_ACK", "0A": "LISTEN", "0B": "CLOSING",
    }
    for name in ("/proc/net/tcp", "/proc/net/tcp6", "/proc/net/udp", "/proc/net/udp6"):
        lines = read(name).splitlines()[1:]
        total_connections += len(lines)
        for line in lines:
            parts = line.split()
            if len(parts) < 4:
                continue
            code = parts[3].upper()
            label = states.get(code)
            if label:
                connections[label] = connections.get(label, 0) + 1
            if name.startswith("/proc/net/tcp") and code == "0A":
                listening += 1

    return {
        "interfaces": interfaces,
        "sendRate": round(totals[1]),
        "recvRate": round(totals[0]),
        "connections": connections,
        "connectionTotal": total_connections,
        "listeningPorts": listening,
        "source": "host",
    }


# --------------------------------------------------------------------------- #
# GPU
# --------------------------------------------------------------------------- #
GPU_CORE = [
    "index", "name", "uuid", "pci.bus_id", "driver_version", "pstate",
    "temperature.gpu", "utilization.gpu", "utilization.memory",
    "memory.total", "memory.used", "memory.free",
    "power.draw", "power.limit", "fan.speed",
    "clocks.current.graphics", "clocks.current.sm", "clocks.current.memory",
    "persistence_mode", "compute_mode",
]
GPU_EXTRA = [
    "temperature.memory", "power.default_limit", "power.max_limit", "power.min_limit",
    "enforced.power.limit", "clocks.max.graphics", "clocks.max.sm", "clocks.max.memory",
    "pcie.link.gen.current", "pcie.link.gen.max", "pcie.link.width.current",
    "pcie.link.width.max", "ecc.mode.current", "ecc.errors.corrected.volatile.total",
    "ecc.errors.uncorrected.volatile.total", "retired_pages.pending",
    "encoder.stats.sessionCount", "encoder.stats.averageFps", "serial", "vbios_version",
    "utilization.decoder", "utilization.encoder", "display_mode", "display_active",
]
GPU_APPS = ["gpu_uuid", "pid", "process_name", "used_memory"]


def nvidia_rows(fields):
    rc, out, _ = run(["nvidia-smi", "--query-gpu=" + ",".join(fields),
                      "--format=csv,noheader,nounits"], timeout=10)
    if rc != 0 or not out.strip():
        return None
    rows = []
    for line in out.strip().splitlines():
        values = [item.strip() for item in line.split(",")]
        if len(values) < len(fields):
            values += [""] * (len(fields) - len(values))
        rows.append(dict(zip(fields, values)))
    return rows


def driver_info(state):
    cached = state.get("driver") or {}
    if cached and time.time() - cached.get("at", 0) < 300:
        return cached.get("info") or {}
    info = {"available": False, "reason": None}
    rc, out, _ = run(["nvidia-smi", "--query-gpu=driver_version,name", "--format=csv,noheader"])
    if rc == 0 and out.strip():
        info = {"available": True, "reason": None,
                "driverVersion": out.strip().splitlines()[0].split(",")[0].strip() or None}
        rc2, banner, _ = run(["nvidia-smi"])
        if rc2 == 0:
            match = re.search(r"CUDA Version\s*:\s*([0-9.]+)", banner)
            if match:
                info["cudaVersion"] = match.group(1)
    else:
        info["reason"] = "nvidia-smi 不可用"
    state["driver"] = {"at": time.time(), "info": info}
    return info


def gpu_section(state):
    info = driver_info(state)
    if not info.get("available"):
        return {"available": False, "reason": info.get("reason") or "nvidia-smi 不可用",
                "driver": info, "gpus": []}
    rows = nvidia_rows(GPU_CORE + GPU_EXTRA)
    if rows is None:
        rows = nvidia_rows(GPU_CORE)
    if rows is None:
        return {"available": False, "reason": "nvidia-smi 查询失败", "driver": info, "gpus": []}
    devices = []
    for row in rows:
        total = number(row.get("memory.total"))
        used = number(row.get("memory.used"))
        free = number(row.get("memory.free"))
        if free is None and total is not None and used is not None:
            free = total - used
        draw = number(row.get("power.draw"))
        limit = number(row.get("power.limit"))
        enforced = number(row.get("enforced.power.limit"))
        default = number(row.get("power.default_limit"))
        effective = limit or enforced or default
        devices.append({
            "index": number(row.get("index")),
            "name": row.get("name") or None,
            "uuid": row.get("uuid") or None,
            "pciBusId": row.get("pci.bus_id") or None,
            "driverVersion": row.get("driver_version") or None,
            "serial": row.get("serial") or None,
            "vbiosVersion": row.get("vbios_version") or None,
            "pstate": row.get("pstate") or None,
            "temperature": number(row.get("temperature.gpu")),
            "memoryTemperature": number(row.get("temperature.memory")),
            "utilization": number(row.get("utilization.gpu")),
            "memoryUtilization": number(row.get("utilization.memory")),
            "encoderUtilization": number(row.get("utilization.encoder")),
            "decoderUtilization": number(row.get("utilization.decoder")),
            "memory": {"total": total, "used": used, "free": free},
            "power": {
                "draw": draw, "limit": limit, "defaultLimit": default,
                "minLimit": number(row.get("power.min_limit")),
                "maxLimit": number(row.get("power.max_limit")),
                "enforcedLimit": enforced, "effectiveLimit": effective,
                "percent": round(draw / effective * 100, 1)
                if draw is not None and effective else None,
            },
            "fanSpeed": number(row.get("fan.speed")),
            "clocks": {
                "graphics": number(row.get("clocks.current.graphics")),
                "sm": number(row.get("clocks.current.sm")),
                "memory": number(row.get("clocks.current.memory")),
                "maxGraphics": number(row.get("clocks.max.graphics")),
                "maxSm": number(row.get("clocks.max.sm")),
                "maxMemory": number(row.get("clocks.max.memory")),
            },
            "pcie": {
                "genCurrent": number(row.get("pcie.link.gen.current")),
                "genMax": number(row.get("pcie.link.gen.max")),
                "widthCurrent": number(row.get("pcie.link.width.current")),
                "widthMax": number(row.get("pcie.link.width.max")),
            },
            "ecc": {
                "mode": row.get("ecc.mode.current") or None,
                "corrected": number(row.get("ecc.errors.corrected.volatile.total")),
                "uncorrected": number(row.get("ecc.errors.uncorrected.volatile.total")),
            },
            "persistenceMode": row.get("persistence_mode") or None,
            "computeMode": row.get("compute_mode") or None,
            "displayMode": row.get("display_mode") or None,
            "displayActive": row.get("display_active") or None,
            "retiredPagesPending": row.get("retired_pages.pending") or None,
            "encoderSessions": number(row.get("encoder.stats.sessionCount")),
            "encoderFps": number(row.get("encoder.stats.averageFps")),
        })
    return {"available": True, "reason": None, "driver": info, "gpus": devices}


def gpu_apps():
    rc, out, _ = run(["nvidia-smi", "--query-compute-apps=" + ",".join(GPU_APPS),
                      "--format=csv,noheader,nounits"], timeout=8)
    if rc != 0 or not out.strip():
        return []
    rows = []
    for line in out.strip().splitlines():
        values = [item.strip() for item in line.split(",")]
        if len(values) < len(GPU_APPS):
            values += [""] * (len(GPU_APPS) - len(values))
        rows.append(dict(zip(GPU_APPS, values)))
    return rows


# --------------------------------------------------------------------------- #
# Processes
# --------------------------------------------------------------------------- #
def boot_time():
    for line in read("/proc/stat").splitlines():
        if line.startswith("btime "):
            try:
                return int(line.split()[1])
            except (IndexError, ValueError):
                return 0
    return 0


def process_rows(state, total_ticks, limit, sort_by):
    previous = state.get("procs") or {}
    next_state = {}
    boot = boot_time()
    mem_match = re.search(r"MemTotal:\s+(\d+)", read("/proc/meminfo"))
    total_mem = int(mem_match.group(1)) * 1024 if mem_match else 0
    rows = []
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        pid = int(name)
        stat = read("/proc/%s/stat" % pid)
        if not stat:
            continue
        left = stat.find("(")
        right = stat.rfind(")")
        if left < 0 or right < 0:
            continue
        comm = stat[left + 1:right]
        fields = stat[right + 2:].split()
        if len(fields) < 20:
            continue
        try:
            utime = int(fields[11])
            stime = int(fields[12])
            threads = int(fields[17])
            starttime = int(fields[19])
            status = fields[0]
        except (ValueError, IndexError):
            continue
        ticks = utime + stime
        next_state[str(pid)] = ticks
        old = previous.get(str(pid))
        cpu_percent = round(100.0 * max(0, ticks - old) / total_ticks, 1) if old is not None and total_ticks > 0 else 0.0
        status_text = read("/proc/%s/status" % pid)
        rss_match = re.search(r"VmRSS:\s+(\d+)", status_text)
        rss = int(rss_match.group(1)) * 1024 if rss_match else 0
        try:
            uid = os.stat("/proc/%s" % pid).st_uid
            username = pwd.getpwuid(uid).pw_name
        except (KeyError, OSError):
            username = str(os.stat("/proc/%s" % pid).st_uid) if os.path.exists("/proc/%s" % pid) else "?"
        cmdline = read("/proc/%s/cmdline" % pid).replace("\0", " ").strip()
        try:
            exe = os.readlink("/proc/%s/exe" % pid)
        except OSError:
            exe = ""
        rows.append({
            "pid": pid,
            "name": comm,
            "username": username,
            "status": status,
            "cpuPercent": cpu_percent,
            "memoryPercent": round(100.0 * rss / total_mem, 2) if total_mem else 0.0,
            "memoryRss": rss,
            "numThreads": threads,
            "createTime": boot + starttime / HZ if boot else 0,
            "cmdline": cmdline or comm,
            "exe": exe,
        })
    state["procs"] = next_state
    rows.sort(key=(lambda item: -(item["memoryPercent"] or 0)) if sort_by == "memory"
              else (lambda item: -(item["cpuPercent"] or 0)))
    return rows[:limit], rows


def process_details(pid, previous_ticks=None, total_ticks=0, total_mem=0, boot=0.0):
    stat = read("/proc/%s/stat" % pid)
    if not stat:
        return None
    left = stat.find("(")
    right = stat.rfind(")")
    comm = stat[left + 1:right]
    fields = stat[right + 2:].split()
    status = threads = None
    utime = stime = starttime = 0
    try:
        status = fields[0]
        utime = int(fields[11])
        stime = int(fields[12])
        threads = int(fields[17])
        starttime = int(fields[19])
    except (IndexError, ValueError):
        pass
    ticks = utime + stime
    cpu_percent = (round(100.0 * max(0, ticks - previous_ticks) / total_ticks, 1)
                   if previous_ticks is not None and total_ticks > 0 else 0.0)
    status_text = read("/proc/%s/status" % pid)
    rss_match = re.search(r"VmRSS:\s+(\d+)", status_text)
    rss = int(rss_match.group(1)) * 1024 if rss_match else 0
    try:
        uid = os.stat("/proc/%s" % pid).st_uid
        username = pwd.getpwuid(uid).pw_name
    except (KeyError, OSError):
        username = None
    cmdline = read("/proc/%s/cmdline" % pid).replace("\0", " ").strip()
    return {"pid": pid, "name": comm, "user": username, "status": status,
            "threads": threads, "cmdline": cmdline or comm,
            "createTime": boot + starttime / float(HZ) if starttime else None,
            "ticks": ticks, "cpuPercent": cpu_percent,
            "memoryRss": rss,
            "memoryPercent": round(100.0 * rss / total_mem, 2) if total_mem else 0.0}


def looks_like_python(name, cmdline):
    return bool(PY_RE.search(name or "") or PY_RE.search((cmdline or "").split(" ")[0] if cmdline else ""))


def gpu_process_rows(state, limit):
    info = gpu_section(state)
    index_by_uuid = {device.get("uuid"): device.get("index") for device in info.get("gpus", []) if device.get("uuid")}
    # Same per-PID baseline the process table uses, so GPU tasks show CPU/RSS.
    previous = state.get("procs") or {}
    total, _ = read_cpu_times()
    prev_total = (state.get("cpu") or {}).get("total")
    delta_total = sum(max(0, a - b) for a, b in zip(total, prev_total)) if prev_total else 0
    mem_match = re.search(r"MemTotal:\s+(\d+)", read("/proc/meminfo"))
    total_mem = int(mem_match.group(1)) * 1024 if mem_match else 0
    boot = boot_time()
    tracked = dict(previous)
    rows = []
    for row in gpu_apps():
        pid_value = number(row.get("pid"))
        if pid_value is None:
            continue
        pid = int(pid_value)
        detail = process_details(pid, previous.get(str(pid)), delta_total, total_mem, boot) or {}
        if detail.get("ticks") is not None:
            tracked[str(pid)] = detail["ticks"]
        name = row.get("process_name") or detail.get("name") or ""
        if name.lower() in INVALID:
            name = detail.get("name") or ""
        rows.append({
            "pid": pid,
            "gpuUuid": row.get("gpu_uuid") or None,
            "gpuIndex": index_by_uuid.get(row.get("gpu_uuid")),
            "processName": name or ("pid:%s" % pid),
            "usedMemoryMiB": number(row.get("used_memory")),
            "user": detail.get("user"),
            "cpuPercent": detail.get("cpuPercent"),
            "memoryRss": detail.get("memoryRss"),
            "memoryPercent": detail.get("memoryPercent"),
            "cmdline": detail.get("cmdline"),
            "status": detail.get("status"),
            "threads": detail.get("threads"),
            "createTime": detail.get("createTime"),
            "running": bool(detail),
            "isPython": looks_like_python(name, detail.get("cmdline")),
        })
    rows.sort(key=lambda item: (item["gpuIndex"] is None, item["gpuIndex"] or 0,
                                -(item["usedMemoryMiB"] or 0), item["pid"]))
    state["procs"] = tracked
    return {"available": info["available"], "reason": info["reason"], "gpus": info["gpus"],
            "processes": rows[:limit]}


# --------------------------------------------------------------------------- #
# System info
# --------------------------------------------------------------------------- #
def system_section():
    os_release = {}
    for line in read("/etc/os-release").splitlines():
        key, _, value = line.partition("=")
        os_release[key] = value.strip().strip('"')
    uptime_text = read("/proc/uptime").split()
    uptime = float(uptime_text[0]) if uptime_text else 0.0
    load = read("/proc/loadavg").split()
    physical = set()
    cpuinfo = read("/proc/cpuinfo")
    for block in cpuinfo.split("\n\n"):
        physical_id = re.search(r"physical id\s*:\s*(\d+)", block)
        core_id = re.search(r"core id\s*:\s*(\d+)", block)
        if physical_id and core_id:
            physical.add((physical_id.group(1), core_id.group(1)))
    model = re.search(r"model name\s*:\s*(.+)", cpuinfo)
    logical = os.cpu_count() or len(re.findall(r"^processor\s*:", cpuinfo, re.M))
    users = []
    code, out, _ = run(["who"])
    if code == 0:
        for line in out.splitlines():
            parts = line.split()
            if parts:
                host = parts[-1][1:-1] if parts[-1].startswith("(") else None
                users.append({"name": parts[0], "terminal": parts[1] if len(parts) > 1 else None,
                              "host": host, "started": 0})
    kernel = os.uname().release
    os_name = os_release.get("PRETTY_NAME") or os_release.get("NAME") or "Linux"
    freqs = [float(value) for value in re.findall(r"cpu MHz\s*:\s*([0-9.]+)", cpuinfo)]
    min_khz = number(read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_min_freq").strip() or None)
    max_khz = number(read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq").strip() or None)
    return {
        "hostname": socket.gethostname(),
        "fqdn": socket.gethostname(),
        "os": os_name,
        "platform": sys.platform,
        "platformDetail": "%s · %s" % (os_name, kernel),
        "machine": os.uname().machine,
        "kernel": kernel,
        "pythonVersion": sys.version.split()[0],
        "cpuModel": model.group(1).strip() if model else "CPU",
        "cpuCoresLogical": logical,
        "cpuCoresPhysical": len(physical) or logical,
        "cpuFreqCurrent": round(sum(freqs) / len(freqs)) if freqs else None,
        "cpuFreqMin": round(min_khz / 1000) if min_khz else None,
        "cpuFreqMax": round(max_khz / 1000) if max_khz else None,
        "loadAverage": [float(value) for value in load[:3]] if len(load) >= 3 else None,
        "bootTime": time.time() - uptime,
        "uptimeSeconds": round(uptime),
        "now": time.time(),
        "users": users,
        "pidCount": len([name for name in os.listdir("/proc") if name.isdigit()]),
    }


# --------------------------------------------------------------------------- #
# Snapshot / kill / entry point
# --------------------------------------------------------------------------- #
def snapshot(state, top):
    started = time.time()
    total, _ = read_cpu_times()
    prev_total = (state.get("cpu") or {}).get("total")
    delta_total = sum(max(0, a - b) for a, b in zip(total, prev_total)) if prev_total else 0
    processes, all_rows = process_rows(state, delta_total, top, "cpu")
    by_status = {}
    for row in all_rows:
        status = row.get("status") or "unknown"
        by_status[status] = by_status.get(status, 0) + 1
    return {
        "ts": time.time(),
        "interval": 0,
        "collectSeconds": round(time.time() - started, 3),
        "system": system_section(),
        "cpu": cpu_section(state),
        "memory": memory_section(state),
        "disk": disk_section(state),
        "network": network_section(state),
        "temperature": {"sensors": [], "fans": [], "cpu": None, "available": False},
        "gpu": gpu_section(state),
        "processes": processes,
        "processScan": {"scannedAt": time.time(), "seconds": round(time.time() - started, 3),
                        "interval": 5.0, "total": len(all_rows), "details": True},
        "byStatus": by_status,
    }


def do_kill(pid, signal_name, tree):
    if pid <= 1:
        return {"ok": False, "error": "refusing to signal pid <= 1"}
    sig = getattr(signal, "SIG" + signal_name.upper(), signal.SIGTERM)
    children = {}
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        stat = read("/proc/%s/stat" % name)
        right = stat.rfind(")")
        fields = stat[right + 2:].split() if right >= 0 else []
        if len(fields) < 2:
            continue
        try:
            children.setdefault(int(fields[1]), []).append(int(name))
        except ValueError:
            continue
    targets = []
    if tree:
        stack = [pid]
        while stack:
            current = stack.pop()
            targets.extend(children.get(current, []))
            stack.extend(children.get(current, []))
    targets.append(pid)
    for target in targets:
        try:
            os.kill(target, sig)
        except ProcessLookupError:
            continue
        except PermissionError:
            if os.geteuid() != 0:
                result = subprocess.run(["sudo", "-n", sys.executable, __file__, "kill",
                                         "--pid", str(pid), "--signal", signal_name,
                                         "--tree", "1" if tree else "0"],
                                        capture_output=True, text=True)
                if result.returncode == 0 and result.stdout.strip():
                    return json.loads(result.stdout.strip().splitlines()[-1])
            return {"ok": False, "error": "permission denied for process %s" % target}
    return {"ok": True, "signal": signal_name.upper(), "pid": pid}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode")
    parser.add_argument("--top", type=int, default=30)
    parser.add_argument("--sort", default="cpu")
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--pid", type=int, default=0)
    parser.add_argument("--signal", default="TERM")
    parser.add_argument("--tree", type=int, default=0)
    args = parser.parse_args()

    if args.mode == "kill":
        print(json.dumps(do_kill(args.pid, args.signal, bool(args.tree))))
        return

    with Lock():
        state = load_state()
        now = time.time()
        interval = max(0.05, now - (state.get("ts") or now))
        state["ts"] = now
        if args.mode == "snapshot":
            result = snapshot(state, max(1, args.top))
            result["interval"] = round(interval, 3)
        elif args.mode == "processes":
            total, _ = read_cpu_times()
            prev_total = (state.get("cpu") or {}).get("total")
            delta_total = sum(max(0, a - b) for a, b in zip(total, prev_total)) if prev_total else 0
            rows, all_rows = process_rows(state, delta_total, max(1, args.limit), args.sort)
            by_status = {}
            for row in all_rows:
                status = row.get("status") or "unknown"
                by_status[status] = by_status.get(status, 0) + 1
            result = {"processes": rows, "total": len(all_rows), "byStatus": by_status,
                      "scannedAt": time.time(), "scanSeconds": 0.0, "details": True}
        elif args.mode == "gpu":
            result = gpu_section(state)
        elif args.mode == "gpu-processes":
            result = gpu_process_rows(state, max(1, args.limit))
        else:
            raise SystemExit("unknown mode: %s" % args.mode)
        save_state(state)
        print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(str(exc))
        sys.exit(1)
'''