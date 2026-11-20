"""Transport for managed servers.

SSH servers use Paramiko (passwords encrypted at rest); ``transport == "local"``
runs the very same collector script in-process for the machine hosting this
service, so no sshd or credentials are needed.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import platform
import shlex
import shutil
import subprocess
import sys
import threading

import paramiko
from cryptography.fernet import Fernet, InvalidToken

from .agent_script import AGENT_SCRIPT
from .models import Server
from .security import _secret_key

# Paramiko logs "Success for unrequested channel!" when a channel closes while a
# late protocol message is in flight; it is harmless but very noisy per sample.
logging.getLogger("paramiko.transport").setLevel(logging.ERROR)

AGENT_PATH = "/tmp/ssm-agent.py"
AGENT_VERSION = "v3"
_CONNECT_TIMEOUT = 8.0


def _fernet() -> Fernet:
    digest = hashlib.sha256(_secret_key().encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_password(value: str) -> str:
    if not value:
        return ""
    return _fernet().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_password(token: str) -> str:
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def friendly_error(exc: BaseException) -> str:
    """Turn Paramiko/socket noise into an actionable message for the UI."""
    if isinstance(exc, paramiko.AuthenticationException):
        return "SSH 认证失败：用户名或密码不正确"
    if isinstance(exc, paramiko.BadHostKeyException):
        return "SSH 主机密钥校验失败"
    text = str(exc).strip() or exc.__class__.__name__
    low = text.lower()
    if "opening channel" in low:
        # Auth passed but sshd could not start a session: usually a hung
        # systemd-logind / pam_systemd, or the host cannot fork new processes.
        return ("SSH 会话建立超时：目标机 sshd 无法创建会话，"
                "常见于 systemd-logind/pam_systemd 无响应或进程资源不足")
    if isinstance(exc, TimeoutError) or "timed out" in low or "timeout" in low:
        return "SSH 连接超时：请检查 IP、SSH 端口、防火墙与网络连通性"
    if isinstance(exc, ConnectionRefusedError) or "refused" in low:
        return "SSH 连接被拒绝：目标端口未开放或 sshd 未运行"
    if "unable to connect" in low or "no valid connections" in low:
        return "无法连接 SSH 端口：请检查 IP、端口与网络连通性"
    if "name or service not known" in low or "getaddrinfo" in low or "nodename" in low:
        return "无法解析服务器地址，请检查 IP 或域名"
    if "permission denied" in low:
        return "SSH 认证失败：用户名或密码不正确"
    return text[:300]


def is_local(server: Server) -> bool:
    """True when the "server" is the machine running this service itself."""
    return (getattr(server, "transport", "ssh") or "ssh") == "local"


def local_supported() -> bool:
    """The collector parses /proc, so local mode requires Linux."""
    return sys.platform.startswith("linux")


def _run_local_agent(mode: str, args: str, timeout: float) -> str:
    """Run the same collector the SSH agents run, but on this machine."""
    command = [sys.executable, "-c", AGENT_SCRIPT, mode, *shlex.split(args)]
    try:
        proc = subprocess.run(command, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError("本机采集超时，请检查系统负载") from None
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError((detail or f"本机命令执行失败（code={proc.returncode}）")[:400])
    return proc.stdout


def _test_local() -> dict:
    uid: int | None = None
    sudo_ok = False
    if hasattr(os, "geteuid"):
        uid = os.geteuid()
        try:
            sudo_ok = subprocess.run(
                ["sudo", "-n", "true"], capture_output=True, timeout=5).returncode == 0
        except (OSError, subprocess.SubprocessError):
            sudo_ok = False
    return {
        "hostname": platform.node() or "localhost",
        "uid": uid,
        "python": sys.executable,
        "pythonVersion": f"Python {platform.python_version()}",
        "nvidiaSmi": shutil.which("nvidia-smi"),
        "sudoNonInteractive": sudo_ok,
    }


class _Connection:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.client: paramiko.SSHClient | None = None
        self.signature: tuple | None = None


class SSHPool:
    def __init__(self) -> None:
        self._entries: dict[int, _Connection] = {}
        self._agent_ready: set[int] = set()
        self._lock = threading.Lock()

    def _entry(self, server_id: int) -> _Connection:
        with self._lock:
            entry = self._entries.get(server_id)
            if entry is None:
                entry = _Connection()
                self._entries[server_id] = entry
            return entry

    @staticmethod
    def _signature(server: Server) -> tuple:
        return (server.ip, server.ssh_port, server.username, server.password_enc)

    def connect(self, server: Server) -> tuple[_Connection, paramiko.SSHClient]:
        entry = self._entry(server.id)
        signature = self._signature(server)
        with entry.lock:
            client = entry.client
            transport = client.get_transport() if client else None
            if client is not None and entry.signature == signature and transport and transport.is_active():
                return entry, client
            if client is not None:
                try:
                    client.close()
                except Exception:  # noqa: BLE001
                    pass
            password = decrypt_password(server.password_enc)
            if not password:
                raise RuntimeError("该服务器未配置 SSH 密码")
            client = paramiko.SSHClient()
            client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
            try:
                client.connect(
                    hostname=server.ip,
                    port=server.ssh_port or 22,
                    username=server.username,
                    password=password,
                    timeout=_CONNECT_TIMEOUT,
                    banner_timeout=_CONNECT_TIMEOUT,
                    auth_timeout=_CONNECT_TIMEOUT + 4,
                    look_for_keys=False,
                    allow_agent=False,
                )
            except Exception as exc:  # noqa: BLE001 - surface a readable reason
                try:
                    client.close()
                except Exception:  # noqa: BLE001
                    pass
                raise RuntimeError(friendly_error(exc)) from exc
            transport = client.get_transport()
            if transport:
                transport.set_keepalive(30)
            entry.client = client
            entry.signature = signature
            return entry, client

    def invalidate(self, server_id: int) -> None:
        with self._lock:
            entry = self._entries.pop(server_id, None)
            self._agent_ready.discard(server_id)
        if entry:
            with entry.lock:
                try:
                    if entry.client:
                        entry.client.close()
                except Exception:  # noqa: BLE001
                    pass
                entry.client = None

    def execute(self, server: Server, command: str, timeout: float = 15.0) -> tuple[int, str, str]:
        entry, client = self.connect(server)
        with entry.lock:
            try:
                stdin, stdout, stderr = client.exec_command(command, timeout=timeout)
                stdin.close()
                out = stdout.read().decode("utf-8", "replace")
                err = stderr.read().decode("utf-8", "replace")
                code = stdout.channel.recv_exit_status()
                return code, out, err
            except Exception as exc:
                self.invalidate(server.id)
                raise RuntimeError(friendly_error(exc)) from exc

    # ------------------------------------------------------------------ #
    def upload_agent(self, server: Server) -> None:
        entry, client = self.connect(server)
        with entry.lock:
            try:
                stdin, stdout, stderr = client.exec_command(
                    f"cat > {AGENT_PATH}.new && mv {AGENT_PATH}.new {AGENT_PATH}", timeout=20)
                stdin.write(AGENT_SCRIPT)
                stdin.flush()
                stdin.channel.shutdown_write()
                code = stdout.channel.recv_exit_status()
                detail = stderr.read().decode("utf-8", "replace") if code != 0 else ""
            except Exception as exc:  # noqa: BLE001 - surface a readable reason
                self.invalidate(server.id)
                raise RuntimeError(friendly_error(exc)) from exc
            if code != 0:
                raise RuntimeError(f"上传远程采集脚本失败：{detail.strip()[:300]}")
        with self._lock:
            self._agent_ready.add(server.id)

    def ensure_agent(self, server: Server) -> None:
        if is_local(server):
            # Local mode executes the embedded script directly; nothing to upload.
            return
        with self._lock:
            if server.id in self._agent_ready:
                return
        try:
            code, out, _ = self.execute(
                server,
                f"grep -q 'agent-version: {AGENT_VERSION}' {AGENT_PATH} 2>/dev/null && echo ok")
        except Exception:
            code, out = 1, ""
        if code != 0 or "ok" not in out:
            self.upload_agent(server)
        else:
            with self._lock:
                self._agent_ready.add(server.id)

    def run_agent(self, server: Server, mode: str, args: str = "", timeout: float = 25.0) -> str:
        if is_local(server):
            return _run_local_agent(mode, args, timeout)
        self.ensure_agent(server)
        command = f"python3 {AGENT_PATH} {mode} {args}".strip()
        code, out, err = self.execute(server, command, timeout=timeout)
        if code != 0:
            # The script may have been removed between checks; re-upload once.
            self.upload_agent(server)
            code, out, err = self.execute(server, command, timeout=timeout)
        if code != 0:
            raise RuntimeError((err or out or f"远程命令失败（code={code}）").strip()[:400])
        return out

    def test(self, server: Server) -> dict:
        if is_local(server):
            return _test_local()
        command = (
            'printf "hostname=%s\\n" "$(hostname 2>/dev/null)"'
            '; printf "uid=%s\\n" "$(id -u)"'
            '; printf "python=%s\\n" "$(command -v python3 2>/dev/null)"'
            '; printf "smi=%s\\n" "$(command -v nvidia-smi 2>/dev/null)"'
            '; printf "version=%s\\n" "$(python3 -V 2>&1)"'
            '; printf "sudo=%s\\n" "$(sudo -n true 2>/dev/null && echo yes || echo no)"'
        )
        code, out, err = self.execute(server, command, timeout=15)
        if code != 0:
            raise RuntimeError((err or out or "SSH 命令执行失败").strip()[:400])
        info = {}
        for line in out.splitlines():
            key, _, value = line.partition("=")
            if key:
                info[key.strip()] = value.strip()
        if not info.get("python"):
            raise RuntimeError("远程服务器未安装 python3，无法采集指标")
        self.ensure_agent(server)
        return {
            "hostname": info.get("hostname") or server.hostname,
            "uid": int(info["uid"]) if info.get("uid", "").isdigit() else None,
            "python": info.get("python"),
            "pythonVersion": info.get("version"),
            "nvidiaSmi": info.get("smi") or None,
            "sudoNonInteractive": info.get("sudo") == "yes",
        }

    def open_shell(self, server: Server, cols: int = 80, rows: int = 24):
        if is_local(server):
            raise RuntimeError("本机服务器使用本地终端，不需要 SSH 会话")
        password = decrypt_password(server.password_enc)
        if not password:
            raise RuntimeError("该服务器未配置 SSH 密码")
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                hostname=server.ip,
                port=server.ssh_port or 22,
                username=server.username,
                password=password,
                timeout=_CONNECT_TIMEOUT,
                banner_timeout=_CONNECT_TIMEOUT,
                auth_timeout=_CONNECT_TIMEOUT + 4,
                look_for_keys=False,
                allow_agent=False,
            )
        except Exception as exc:  # noqa: BLE001
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass
            raise RuntimeError(friendly_error(exc)) from exc
        transport = client.get_transport()
        if transport:
            transport.set_keepalive(30)
        channel = client.invoke_shell(term="xterm-256color", width=cols, height=rows)
        channel.settimeout(0.5)
        return client, channel

    def kill(self, server: Server, pid: int, force: bool, tree: bool) -> dict:
        signal_name = "KILL" if force else "TERM"
        if is_local(server):
            try:
                out = _run_local_agent(
                    "kill",
                    f"--pid {int(pid)} --signal {signal_name} --tree {'1' if tree else '0'}",
                    20,
                )
                return json.loads(out.strip().splitlines()[-1])
            except Exception as exc:  # noqa: BLE001 - report instead of raising
                return {"ok": False, "error": str(exc)[:300]}
        self.ensure_agent(server)
        command = (
            f"python3 {AGENT_PATH} kill --pid {int(pid)} --signal {signal_name} "
            f"--tree {'1' if tree else '0'}"
        )
        code, out, err = self.execute(server, command, timeout=20)
        if code != 0:
            return {"ok": False, "error": (err or out or "远程终止失败").strip()[:300]}
        try:
            return json.loads(out.strip().splitlines()[-1])
        except Exception:  # noqa: BLE001
            return {"ok": False, "error": out.strip()[:300]}


ssh_pool = SSHPool()