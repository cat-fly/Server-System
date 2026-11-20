"""Web terminal sessions.

On POSIX a real PTY is allocated so interactive programs (vim, top, ssh, ...)
behave normally. On Windows - development machines only - the shell is wired to
pipes, which is enough to run and debug commands but is not a true console.
"""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import socket
import subprocess
import threading
import time
import uuid

from .config import get_settings

POSIX = os.name != "nt"

if POSIX:
    import fcntl
    import pty
    import signal
    import struct
    import termios

_MAX_PENDING_CHUNKS = 4096
_READ_SIZE = 16384
# Keep a detached session (page switched / browser refreshed) alive so the user
# can re-attach and see the same shell plus its scrollback.
_DETACHED_TTL = 30 * 60
_SCROLLBACK_LIMIT = 512 * 1024


class TerminalSession:
    def __init__(self, session_id: str, command: list[str], cwd: str | None,
                 cols: int, rows: int, loop: asyncio.AbstractEventLoop,
                 owner_id: int | None = None, server_id: int | None = None) -> None:
        self.id = session_id
        self.command = command
        self.cwd = cwd
        self.owner_id = owner_id
        # Set for "本机" servers so re-attach can validate the machine too.
        self.server_id = server_id
        self.cols = cols
        self.rows = rows
        self.created_at = time.time()
        self.last_active = self.created_at
        self.attached = True
        # Raw output replay so a refreshed page can restore the screen.
        self.scrollback = bytearray()
        self.exit_code: int | None = None
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=_MAX_PENDING_CHUNKS)
        self._loop = loop
        self._closed = False
        self._reader: threading.Thread | None = None

        env = os.environ.copy()
        env.update({
            "TERM": "xterm-256color",
            "COLORTERM": "truecolor",
            "LANG": env.get("LANG", "C.UTF-8"),
        })

        self.master_fd: int | None = None
        if POSIX:
            self.master_fd, slave_fd = pty.openpty()
            self._set_winsize(self.master_fd, rows, cols)
            self.proc = subprocess.Popen(
                command,
                stdin=slave_fd, stdout=slave_fd, stderr=slave_fd,
                cwd=cwd, env=env, preexec_fn=os.setsid, close_fds=True,
            )
            os.close(slave_fd)
        else:
            self.proc = subprocess.Popen(
                command,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, cwd=cwd, env=env, bufsize=0,
            )

        self._reader = threading.Thread(target=self._read_loop, name=f"term-{session_id}", daemon=True)
        self._reader.start()

    # ------------------------------------------------------------------ #
    @staticmethod
    def _set_winsize(fd: int, rows: int, cols: int) -> None:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def _read_loop(self) -> None:
        try:
            if self.master_fd is not None:
                while not self._closed:
                    try:
                        data = os.read(self.master_fd, _READ_SIZE)
                    except OSError:
                        break
                    if not data:
                        break
                    self._emit(data)
            else:
                stream = self.proc.stdout
                while not self._closed and stream is not None:
                    data = stream.read1(_READ_SIZE) if hasattr(stream, "read1") else stream.read(_READ_SIZE)
                    if not data:
                        break
                    self._emit(data)
        finally:
            code = self.proc.wait()
            self.exit_code = code
            self._emit_json({"type": "exit", "code": code})
            self._closed = True

    def _emit(self, data: bytes) -> None:
        self._remember(data)
        self._push(data)

    def _remember(self, data: bytes) -> None:
        self.scrollback.extend(data)
        overflow = len(self.scrollback) - _SCROLLBACK_LIMIT
        if overflow > 0:
            del self.scrollback[:overflow]

    def snapshot(self) -> bytes:
        return bytes(self.scrollback)

    def mark_attached(self) -> None:
        self.attached = True
        self.last_active = time.time()
        try:
            while True:
                self.queue.get_nowait()
        except asyncio.QueueEmpty:
            pass

    def mark_detached(self) -> None:
        self.attached = False
        self.last_active = time.time()

    def _emit_json(self, payload: dict) -> None:
        self._push(("json", payload))

    def _push(self, item) -> None:
        def _do() -> None:
            try:
                self.queue.put_nowait(item)
            except asyncio.QueueFull:
                try:
                    self.queue.get_nowait()
                    self.queue.put_nowait(item)
                except (asyncio.QueueEmpty, asyncio.QueueFull):
                    pass

        try:
            self._loop.call_soon_threadsafe(_do)
        except RuntimeError:
            pass

    # ------------------------------------------------------------------ #
    def write(self, data: bytes) -> None:
        if self._closed:
            return
        if self.master_fd is not None:
            os.write(self.master_fd, data)
        elif self.proc.stdin is not None:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()

    def resize(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        if self.master_fd is not None:
            try:
                self._set_winsize(self.master_fd, rows, cols)
                if self.proc.poll() is None:
                    os.kill(self.proc.pid, signal.SIGWINCH)
            except OSError:
                pass

    @property
    def alive(self) -> bool:
        return not self._closed and self.proc.poll() is None

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self.proc.poll() is None:
            if POSIX:
                try:
                    os.killpg(os.getpgid(self.proc.pid), signal.SIGHUP)
                except (OSError, ProcessLookupError):
                    pass
                try:
                    self.proc.terminate()
                    self.proc.wait(timeout=2)
                except (subprocess.TimeoutExpired, OSError):
                    try:
                        self.proc.kill()
                    except OSError:
                        pass
            else:
                try:
                    self.proc.kill()
                except OSError:
                    pass
        if self.master_fd is not None:
            try:
                os.close(self.master_fd)
            except OSError:
                pass
            self.master_fd = None
        self._push(("json", {"type": "exit", "code": self.exit_code, "reason": "closed"}))

    def info(self) -> dict:
        return {
            "id": self.id,
            "command": " ".join(self.command),
            "cwd": self.cwd or os.getcwd(),
            "cols": self.cols,
            "rows": self.rows,
            "createdAt": self.created_at,
            "serverId": self.server_id,
            "alive": self.alive,
            "exitCode": self.exit_code,
        }


class RemoteTerminalSession:
    """Interactive SSH shell on a managed server."""

    def __init__(self, session_id: str, server, cols: int, rows: int,
                 loop: asyncio.AbstractEventLoop,
                 owner_id: int | None = None) -> None:
        from .ssh import ssh_pool

        self.id = session_id
        self.server_id = server.id
        self.server_name = server.name
        self.owner_id = owner_id
        self.command = ["ssh", f"{server.username}@{server.ip}:{server.ssh_port}"]
        self.cwd = "/"
        self.cols = cols
        self.rows = rows
        self.created_at = time.time()
        self.last_active = self.created_at
        self.attached = True
        self.scrollback = bytearray()
        self.exit_code: int | None = None
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=_MAX_PENDING_CHUNKS)
        self._loop = loop
        self._closed = False
        self.client, self.channel = ssh_pool.open_shell(server, cols, rows)
        self._reader = threading.Thread(
            target=self._read_loop, name=f"ssh-term-{session_id}", daemon=True)
        self._reader.start()

    def _read_loop(self) -> None:
        try:
            while not self._closed:
                try:
                    data = self.channel.recv(_READ_SIZE)
                except socket.timeout:
                    continue
                except Exception:  # noqa: BLE001
                    break
                if not data:
                    break
                self._remember(data)
                self._push(data)
        finally:
            self.exit_code = 0
            self._emit_json({"type": "exit", "code": 0})
            self._closed = True

    def _remember(self, data: bytes) -> None:
        self.scrollback.extend(data)
        overflow = len(self.scrollback) - _SCROLLBACK_LIMIT
        if overflow > 0:
            del self.scrollback[:overflow]

    def snapshot(self) -> bytes:
        return bytes(self.scrollback)

    def mark_attached(self) -> None:
        self.attached = True
        self.last_active = time.time()
        try:
            while True:
                self.queue.get_nowait()
        except asyncio.QueueEmpty:
            pass

    def mark_detached(self) -> None:
        self.attached = False
        self.last_active = time.time()

    def _emit_json(self, payload: dict) -> None:
        self._push(("json", payload))

    def _push(self, item) -> None:
        def _do() -> None:
            try:
                self.queue.put_nowait(item)
            except asyncio.QueueFull:
                try:
                    self.queue.get_nowait()
                    self.queue.put_nowait(item)
                except (asyncio.QueueEmpty, asyncio.QueueFull):
                    pass

        try:
            self._loop.call_soon_threadsafe(_do)
        except RuntimeError:
            pass

    def write(self, data: bytes) -> None:
        if self._closed:
            return
        try:
            self.channel.send(data)
        except Exception:  # noqa: BLE001
            self._closed = True

    def resize(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        try:
            self.channel.resize_pty(width=cols, height=rows)
        except Exception:  # noqa: BLE001
            pass

    @property
    def alive(self) -> bool:
        return not self._closed and not self.channel.closed

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            self.channel.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            self.client.close()
        except Exception:  # noqa: BLE001
            pass
        self._push(("json", {"type": "exit", "code": self.exit_code, "reason": "closed"}))

    def info(self) -> dict:
        return {
            "id": self.id,
            "command": " ".join(self.command),
            "cwd": self.cwd,
            "cols": self.cols,
            "rows": self.rows,
            "createdAt": self.created_at,
            "mode": "ssh",
            "serverId": self.server_id,
            "serverName": self.server_name,
            "alive": self.alive,
            "exitCode": self.exit_code,
        }


class TerminalManager:
    def __init__(self) -> None:
        self._sessions: dict[str, TerminalSession | RemoteTerminalSession] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _shell_command() -> list[str]:
        settings = get_settings()
        shell = settings.shell.strip()
        try:
            # posix=False keeps Windows backslash paths intact.
            parts = shlex.split(shell, posix=POSIX)
        except ValueError:
            parts = [shell]
        if not parts:
            parts = ["/bin/sh" if POSIX else "cmd.exe"]
        if POSIX and len(parts) == 1 and os.path.basename(parts[0]) in {"bash", "zsh", "sh", "fish"}:
            parts.append("-l")
        return parts

    def create(self, loop: asyncio.AbstractEventLoop, cols: int = 80, rows: int = 24,
               cwd: str | None = None,
               owner_id: int | None = None,
               server_id: int | None = None) -> TerminalSession:
        from . import runtime_config

        limit = runtime_config.get_int(
            "feature.terminal_max_sessions", get_settings().terminal_max_sessions)
        command = self._shell_command()
        with self._lock:
            self.reap()
            if len(self._sessions) >= limit:
                raise RuntimeError(f"terminal session limit reached ({limit})")
            session = TerminalSession(uuid.uuid4().hex[:12], command,
                                      cwd or os.getcwd(),
                                      cols, rows, loop,
                                      owner_id=owner_id, server_id=server_id)
            self._sessions[session.id] = session
            return session

    def create_remote(self, server, loop: asyncio.AbstractEventLoop,
                      cols: int = 80, rows: int = 24,
                      owner_id: int | None = None) -> RemoteTerminalSession:
        from . import runtime_config

        limit = runtime_config.get_int(
            "feature.terminal_max_sessions", get_settings().terminal_max_sessions)
        with self._lock:
            self.reap()
            if len(self._sessions) >= limit:
                raise RuntimeError(f"terminal session limit reached ({limit})")
            session = RemoteTerminalSession(
                uuid.uuid4().hex[:12], server, cols, rows, loop, owner_id=owner_id)
            self._sessions[session.id] = session
            return session

    def get(self, session_id: str) -> TerminalSession | RemoteTerminalSession | None:
        return self._sessions.get(session_id)

    def remove(self, session_id: str) -> None:
        with self._lock:
            session = self._sessions.pop(session_id, None)
        if session is not None:
            session.close()

    def reap(self) -> None:
        now = time.time()
        for sid, session in list(self._sessions.items()):
            expired = (not session.attached
                       and now - session.last_active > _DETACHED_TTL)
            if not session.alive or expired:
                session.close()
                self._sessions.pop(sid, None)

    def list(self, user_id: int | None = None, include_all: bool = False) -> list[dict]:
        self.reap()
        return [
            s.info() for s in self._sessions.values()
            if include_all or user_id is None or s.owner_id in (None, user_id)
        ]

    def belongs_to(self, session, user_id: int | None, is_admin: bool) -> bool:
        return is_admin or user_id is None or session.owner_id in (None, user_id)

    def close_all(self) -> None:
        with self._lock:
            for session in self._sessions.values():
                session.close()
            self._sessions.clear()


terminals = TerminalManager()
