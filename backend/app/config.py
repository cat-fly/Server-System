"""Runtime configuration, all values come from environment variables."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


def _detect_host_root() -> str | None:
    """Inside the container the host filesystem is bind-mounted at /host.

    When present we read /host/proc and /host/sys so that disk and sensor
    data describe the machine instead of the container.
    """
    explicit = os.getenv("SSM_HOST_ROOT")
    if explicit is not None:
        return explicit or None
    candidate = Path("/host")
    if (candidate / "proc").is_dir() and (candidate / "sys").is_dir():
        return str(candidate)
    return None


class Settings:
    def __init__(self) -> None:
        self.host: str = os.getenv("SSM_HOST", "0.0.0.0")
        self.port: int = _env_int("SSM_PORT", 8000)

        # Persistent state (SQLite database, signing key) lives in the data dir.
        self.data_dir: Path = Path(
            os.getenv("SSM_DATA_DIR")
            or Path(__file__).resolve().parent.parent / "data"
        )
        self.database_url: str = os.getenv("SSM_DATABASE_URL") or (
            f"sqlite:///{(self.data_dir / 'server_system.db').as_posix()}"
        )

        # Bootstrap administrator, created only when the user table is empty.
        self.admin_account: str = os.getenv("SSM_ADMIN_ACCOUNT", "admin")
        self.admin_password: str = os.getenv("SSM_ADMIN_PASSWORD", "admin123")
        self.admin_name: str = os.getenv("SSM_ADMIN_NAME", "系统管理员")
        self.admin_email: str = os.getenv("SSM_ADMIN_EMAIL", "admin@example.com")

        # Auth
        self.secret_key: str = os.getenv("SSM_SECRET_KEY") or ""
        self.session_ttl: int = _env_int("SSM_SESSION_TTL", 60 * 60 * 12)

        # Live stream (initial defaults; runtime values live in the settings table)
        self.refresh_interval: float = max(0.5, _env_float("SSM_REFRESH_INTERVAL", 2.0))
        self.history_size: int = max(30, _env_int("SSM_HISTORY_SIZE", 900))
        # A full process scan is an order of magnitude more expensive than every
        # other collector, so it runs on its own, slower cadence.
        self.process_interval: float = max(
            self.refresh_interval, _env_float("SSM_PROCESS_INTERVAL", 5.0))

        # Host awareness
        self.host_root: str | None = _detect_host_root()

        # Terminal
        self.terminal_enabled: bool = _env_bool("SSM_TERMINAL_ENABLED", True)
        self.shell: str = os.getenv("SSM_SHELL") or self._default_shell()
        self.terminal_max_sessions: int = _env_int("SSM_TERMINAL_MAX_SESSIONS", 16)

        # GPU
        self.nvidia_smi: str = os.getenv("SSM_NVIDIA_SMI") or self._default_nvidia_smi()

        # Limits
        self.top_processes: int = _env_int("SSM_TOP_PROCESSES", 30)
        self.allow_process_control: bool = _env_bool("SSM_ALLOW_PROCESS_CONTROL", True)

        self.cors_origins: list[str] = [
            o.strip() for o in os.getenv("SSM_CORS_ORIGINS", "").split(",") if o.strip()
        ]
        self.static_dir: Path = Path(
            os.getenv("SSM_STATIC_DIR")
            or Path(__file__).resolve().parent.parent / "static"
        )

    @staticmethod
    def _default_shell() -> str:
        if os.name == "nt":
            return os.getenv("COMSPEC", "powershell.exe")
        return os.getenv("SHELL") or "/bin/bash"

    @staticmethod
    def _default_nvidia_smi() -> str:
        if os.name == "nt":
            return r"C:\Windows\System32\nvidia-smi.exe"
        return "nvidia-smi"

    @property
    def auth_enabled(self) -> bool:
        # Username/password + JWT is always required - there is no open mode.
        return True


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
