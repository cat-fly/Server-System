"""Editable runtime settings.

Values live in the ``settings`` table so administrators can change them from the
UI. Reads go through a short-lived cache because the metric sampler polls them
on every tick.
"""

from __future__ import annotations

import threading
import time
from typing import Any

from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import Setting

# key, label, group, type, default, min, max, env, description, scale
CATALOG: list[dict[str, Any]] = [
    {
        "key": "monitor.refresh_interval", "label": "指标采样间隔", "group": "监控",
        "type": "float", "default": 2.0, "min": 0.5, "max": 120,
        "env": "SSM_REFRESH_INTERVAL", "scale": 1,
        "description": "看板与实时推送的采样周期（秒），越小越实时，系统开销越高。",
    },
    {
        "key": "monitor.process_interval", "label": "进程扫描间隔", "group": "监控",
        "type": "float", "default": 5.0, "min": 1, "max": 600,
        "env": "SSM_PROCESS_INTERVAL", "scale": 1,
        "description": "完整进程表的扫描周期（秒），与指标采样相互独立。",
    },
    {
        "key": "monitor.history_size", "label": "历史采样点数", "group": "监控",
        "type": "int", "default": 900, "min": 30, "max": 20000,
        "env": "SSM_HISTORY_SIZE", "scale": 1,
        "description": "服务端保留的趋势点数量，决定图表可回放的时间跨度。",
    },
    {
        "key": "monitor.top_processes", "label": "看板 Top 进程数", "group": "监控",
        "type": "int", "default": 30, "min": 5, "max": 500,
        "env": "SSM_TOP_PROCESSES", "scale": 1,
        "description": "实时快照中携带的进程数量。",
    },
    {
        "key": "feature.terminal_enabled", "label": "启用 Web 终端", "group": "功能开关",
        "type": "bool", "default": True, "min": None, "max": None,
        "env": "SSM_TERMINAL_ENABLED", "scale": 1,
        "description": "关闭后所有用户都无法打开 Web Shell（权限也需具备 terminal.use）。",
    },
    {
        "key": "feature.terminal_max_sessions", "label": "终端会话上限", "group": "功能开关",
        "type": "int", "default": 16, "min": 1, "max": 64,
        "env": "SSM_TERMINAL_MAX_SESSIONS", "scale": 1,
        "description": "同时存活的终端会话最大数量。",
    },
    {
        "key": "feature.allow_view_without_gpu", "label": "允许未使用 GPU 时查看", "group": "功能开关",
        "type": "bool", "default": True, "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "关闭后，只有正在使用 GPU（申请已通过且在当前时段内）的用户才能查看服务器看板、GPU 看板、进程与终端等状态功能；内置管理员始终可查看。",
    },
    {
        "key": "feature.allow_process_control", "label": "允许终止进程", "group": "功能开关",
        "type": "bool", "default": True, "min": None, "max": None,
        "env": "SSM_ALLOW_PROCESS_CONTROL", "scale": 1,
        "description": "关闭后任何人都只能查看进程与 GPU 任务，不能停止。",
    },
    {
        "key": "auth.session_ttl_minutes", "label": "登录有效期", "group": "认证",
        "type": "int", "default": 720, "min": 5, "max": 43200,
        "env": "SSM_SESSION_TTL", "scale": 1 / 60,
        "description": "JWT 访问令牌的有效时长（分钟），修改后对新登录生效。",
    },
    {
        "key": "auth.password_min_length", "label": "密码最小长度", "group": "认证",
        "type": "int", "default": 8, "min": 6, "max": 64,
        "env": None, "scale": 1,
        "description": "创建用户与修改密码时校验的最小长度。",
    },
    {
        "key": "gpu.application_enabled", "label": "启用 GPU 申请", "group": "GPU 申请",
        "type": "bool", "default": True, "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "关闭后不再接受新的 GPU 使用申请，已有申请不受影响。",
    },
    {
        "key": "gpu.application_max_days", "label": "单次申请最长天数", "group": "GPU 申请",
        "type": "int", "default": 7, "min": 1, "max": 90,
        "env": None, "scale": 1,
        "description": "单次申请允许占用的最长时长（天）。",
    },
    {
        "key": "gpu.application_auto_approve", "label": "GPU 申请自动审核", "group": "GPU 申请",
        "type": "bool", "default": False, "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "开启后新提交的 GPU 申请会自动审核通过，无需管理员处理；关闭后需人工审核。",
    },
    {
        "key": "gpu.allow_multi_server", "label": "允许跨服务器同时申请", "group": "GPU 申请",
        "type": "bool", "default": True, "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "关闭后，同一用户在任意时刻只能在一台服务器上持有申请（待审核或使用中）；已有申请不会自动释放。",
    },
    {
        "key": "gpu.allow_multi_gpu_same_server", "label": "允许同服务器申请多张 GPU", "group": "GPU 申请",
        "type": "bool", "default": False, "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "开启后，同一用户可在同一台服务器上同时申请多张不同的 GPU；关闭后每台服务器同一时间只保留一条申请。无论开关如何，同一张 GPU 上同一用户只能有一条未结束的申请。",
    },
    {
        "key": "ui.application_page_size", "label": "申请记录每页条数", "group": "界面",
        "type": "int", "default": 10, "min": 5, "max": 100,
        "env": None, "scale": 1,
        "description": "GPU 申请记录列表的默认分页大小，用户也可在页面上临时切换。",
    },
    {
        "key": "ui.gpu_application_notice", "label": "GPU 使用须知", "group": "界面",
        "type": "string",
        "default": (
            "1、已被占用的时间段不可申请\n"
            "2、释放资源前请关闭任务进程\n"
            "3、申请时间段结束前请关闭任务进程（避免误杀导致数据丢失）"
        ),
        "min": None, "max": None,
        "env": None, "scale": 1,
        "description": "点击「申请使用 GPU」时展示的须知，用户勾选确认后才能继续申请；留空则跳过。",
    },
]

BY_KEY: dict[str, dict[str, Any]] = {item["key"]: item for item in CATALOG}

_lock = threading.Lock()
_cache: dict[str, str] | None = None
_cache_at = 0.0
_CACHE_TTL = 2.0


class ConfigError(ValueError):
    pass


def env_seed_value(spec: dict[str, Any]) -> str:
    """Initial value: environment override (if any) else catalogue default."""
    import os

    default = spec["default"]
    raw = os.getenv(spec["env"]) if spec.get("env") else None
    if raw is None or raw.strip() == "":
        value = default
    elif spec["type"] == "bool":
        value = raw.strip().lower() in {"1", "true", "yes", "on"}
    elif spec["type"] == "int":
        try:
            value = int(float(raw)) * spec.get("scale", 1)
        except ValueError:
            value = default
    elif spec["type"] == "float":
        try:
            value = float(raw) * spec.get("scale", 1)
        except ValueError:
            value = default
    else:
        value = raw
    return serialize(spec, value)


def serialize(spec: dict[str, Any], value: Any) -> str:
    if spec["type"] == "bool":
        return "true" if bool(value) else "false"
    if spec["type"] == "int":
        return str(int(float(value)))
    if spec["type"] == "float":
        return f"{float(value):g}"
    return str(value)


def coerce(spec: dict[str, Any], raw: Any) -> str:
    """Validate an incoming value and return the canonical string form."""
    kind = spec["type"]
    if kind == "bool":
        if isinstance(raw, bool):
            return serialize(spec, raw)
        if isinstance(raw, str) and raw.strip().lower() in {"true", "false", "1", "0", "yes", "no", "on", "off"}:
            return serialize(spec, raw.strip().lower() in {"true", "1", "yes", "on"})
        raise ConfigError(f"{spec['label']} 需要布尔值")
    if kind in {"int", "float"}:
        try:
            number = float(raw)
        except (TypeError, ValueError):
            raise ConfigError(f"{spec['label']} 需要数字") from None
        if kind == "int" and number != int(number):
            raise ConfigError(f"{spec['label']} 需要整数")
        if spec.get("min") is not None and number < spec["min"]:
            raise ConfigError(f"{spec['label']} 不能小于 {spec['min']}")
        if spec.get("max") is not None and number > spec["max"]:
            raise ConfigError(f"{spec['label']} 不能大于 {spec['max']}")
        return serialize(spec, int(number) if kind == "int" else number)
    text = str(raw).strip()
    if len(text) > 1900:
        raise ConfigError(f"{spec['label']} 过长（最多 1900 个字符）")
    return text


def _load(force: bool = False) -> dict[str, str]:
    global _cache, _cache_at
    now = time.monotonic()
    with _lock:
        if not force and _cache is not None and now - _cache_at < _CACHE_TTL:
            return _cache
    with SessionLocal() as db:
        rows = {row.key: row.value for row in db.query(Setting).all()}
    with _lock:
        _cache = rows
        _cache_at = time.monotonic()
    return rows


def invalidate() -> None:
    global _cache_at
    with _lock:
        _cache_at = 0.0


def get_str(key: str, default: str = "") -> str:
    value = _load().get(key)
    if value is None:
        spec = BY_KEY.get(key)
        return serialize(spec, spec["default"]) if spec else default
    return value


def get_bool(key: str, default: bool = False) -> bool:
    value = _load().get(key)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def get_int(key: str, default: int = 0) -> int:
    try:
        return int(float(get_str(key)))
    except (TypeError, ValueError):
        return default


def get_float(key: str, default: float = 0.0) -> float:
    try:
        return float(get_str(key))
    except (TypeError, ValueError):
        return default


def entries(db: Session) -> list[dict]:
    rows = {row.key: row for row in db.query(Setting).all()}
    result = []
    for spec in CATALOG:
        row = rows.get(spec["key"])
        result.append({
            "key": spec["key"],
            "label": spec["label"],
            "group": spec["group"],
            "type": spec["type"],
            "value": row.value if row else serialize(spec, spec["default"]),
            "default": serialize(spec, spec["default"]),
            "min": spec.get("min"),
            "max": spec.get("max"),
            "env": spec.get("env"),
            "description": spec["description"],
            "updatedAt": row.updated_at.isoformat() + "Z" if row else None,
            "updatedBy": row.updated_by if row else None,
        })
    return result