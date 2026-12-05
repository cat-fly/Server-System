import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { IconClose, IconPlus, IconRefresh } from '../components/Icons';
import { Empty } from '../components/ui';
import { terminalUrl } from '../lib/api';
import type { AuthStatus, ServerOption } from '../lib/types';

export interface TerminalApi {
  send: (text: string, enter?: boolean) => void;
  clear: () => void;
  reconnect: () => void;
  close: () => void;
  focus: () => void;
}

interface SessionInfo {
  id: string;
  command: string;
  cwd: string;
  cols: number;
  rows: number;
}

interface TermTab {
  id: number;
  /** Backend shell id: lets the page re-attach after switching or refreshing. */
  sessionId: string | null;
}

type Status = 'connecting' | 'open' | 'closed' | 'exited' | 'error';

const THEME = {
  background: '#06090e',
  foreground: '#d7e0ea',
  cursor: '#38bdf8',
  cursorAccent: '#06090e',
  selectionBackground: 'rgba(56,189,248,0.30)',
  black: '#1b2431', red: '#fb7185', green: '#34d399', yellow: '#fbbf24',
  blue: '#60a5fa', magenta: '#a78bfa', cyan: '#38bdf8', white: '#d7e0ea',
  brightBlack: '#4d5f73', brightRed: '#fda4af', brightGreen: '#6ee7b7',
  brightYellow: '#fcd34d', brightBlue: '#93c5fd', brightMagenta: '#c4b5fd',
  brightCyan: '#7dd3fc', brightWhite: '#f4f8fc',
};

const QUICK_COMMANDS = [
  { label: 'GPU 状态', command: 'nvidia-smi' },
  { label: 'GPU 实时', command: 'watch -n 1 nvidia-smi' },
  { label: '资源总览', command: 'top' },
  { label: '磁盘', command: 'df -hT' },
  { label: '内存', command: 'free -h' },
  { label: '端口', command: 'ss -tulnp' },
  { label: 'Docker', command: 'docker ps' },
  { label: '负载', command: 'uptime' },
];

let tabSeq = 1;

const STORAGE_PREFIX = 'ssm.terminal.tabs';

function storageKey(serverId: number | null): string {
  return `${STORAGE_PREFIX}.${serverId ?? 'local'}`;
}

function nextTabId(): number {
  // Time-based ids keep tabs unique across servers and page reloads, so React
  // never reuses a terminal view that belongs to another server's shell.
  tabSeq = Math.max(tabSeq + 1, Date.now());
  return tabSeq;
}

/** Tabs are persisted per server so switching pages or refreshing restores them. */
function loadTabs(serverId: number | null): { tabs: TermTab[]; active: number } {
  try {
    const raw = window.localStorage.getItem(storageKey(serverId));
    if (raw) {
      const parsed = JSON.parse(raw) as { tabs?: TermTab[]; active?: number };
      const tabs = (parsed.tabs ?? [])
        .filter((tab) => typeof tab?.id === 'number')
        .map((tab) => ({
          id: tab.id,
          sessionId: typeof tab.sessionId === 'string' ? tab.sessionId : null,
        }));
      if (tabs.length) {
        tabSeq = Math.max(tabSeq, ...tabs.map((tab) => tab.id));
        const active = tabs.some((tab) => tab.id === parsed.active)
          ? (parsed.active as number)
          : tabs[0].id;
        return { tabs, active };
      }
    }
  } catch {
    /* corrupted storage - start clean */
  }
  const id = nextTabId();
  return { tabs: [{ id, sessionId: null }], active: id };
}

export default function TerminalPage({
  auth, serverId, server,
}: { auth: AuthStatus; serverId: number | null; server?: ServerOption | null }) {
  const bootstrap = useRef(loadTabs(serverId));
  const [tabs, setTabs] = useState<TermTab[]>(bootstrap.current.tabs);
  const [active, setActive] = useState<number>(bootstrap.current.active);
  const apis = useRef(new Map<number, TerminalApi>());
  const statuses = useRef(new Map<number, { status: Status; session?: SessionInfo }>());
  const [, forceRender] = useState(0);
  const serverRef = useRef<number | null>(serverId);
  const persistedServer = useRef<number | null>(serverId);
  // 终端实例只在标签页首次激活时挂载：隐藏容器里 xterm 的字符度量为 0，
  // 提前挂载会导致绘制错乱、并以 80×24 兜底尺寸建连。
  const everVisible = useRef(new Set<number>([bootstrap.current.active]));
  // 渲染期即登记，保证点击标签页的当帧就挂载终端并显示提示。
  everVisible.current.add(active);

  // Terminals are bound to one machine: each server keeps its own tab set.
  useEffect(() => {
    if (serverRef.current === serverId) return;
    serverRef.current = serverId;
    const restored = loadTabs(serverId);
    setTabs(restored.tabs);
    setActive(restored.active);
  }, [serverId]);

  // Drop bookkeeping of tabs that no longer exist (e.g. after a server switch).
  useEffect(() => {
    const ids = new Set(tabs.map((tab) => tab.id));
    for (const key of Array.from(apis.current.keys())) {
      if (!ids.has(key)) apis.current.delete(key);
    }
    for (const key of Array.from(statuses.current.keys())) {
      if (!ids.has(key)) statuses.current.delete(key);
    }
  }, [tabs]);

  // Persist tabs (including shell ids) so a refresh can re-attach.
  useEffect(() => {
    if (persistedServer.current !== serverId) {
      // Wait for the restore effect above before writing this server's state.
      persistedServer.current = serverId;
      return;
    }
    try {
      window.localStorage.setItem(
        storageKey(serverId), JSON.stringify({ tabs, active }));
    } catch {
      /* storage full - terminals still work, just not restored */
    }
  }, [tabs, active, serverId]);

  const publish = useCallback((id: number, value: { status: Status; session?: SessionInfo }) => {
    statuses.current.set(id, value);
    forceRender((n) => n + 1);
  }, []);

  const register = useCallback((id: number, api: TerminalApi | null) => {
    if (api) apis.current.set(id, api);
    else apis.current.delete(id);
  }, []);

  const bindSession = useCallback((id: number, sessionId: string | null) => {
    setTabs((prev) => prev.map((tab) => (
      tab.id === id && tab.sessionId !== sessionId ? { ...tab, sessionId } : tab
    )));
  }, []);

  const addTab = useCallback(() => {
    const id = nextTabId();
    setTabs((prev) => [...prev, { id, sessionId: null }]);
    setActive(id);
  }, []);

  const closeTab = useCallback((id: number) => {
    // Tell the backend to drop the shell instead of keeping it for re-attach.
    apis.current.get(id)?.close();
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (active === id) setActive(next[next.length - 1]?.id ?? 0);
    apis.current.delete(id);
    statuses.current.delete(id);
  }, [tabs, active]);

  useEffect(() => {
    const api = apis.current.get(active);
    if (api) window.setTimeout(() => api.focus(), 60);
  }, [active]);

  if (!auth.terminalEnabled) {
    return (
      <div className="col" style={{ gap: 14 }}>
        <div className="page-head"><div><h1>终端</h1></div></div>
        <Empty>
          Web 终端已被服务端禁用（<code>SSM_TERMINAL_ENABLED=false</code>）。
        </Empty>
      </div>
    );
  }

  const currentStatus = statuses.current.get(active);

  return (
    <>
      <div className="term-toolbar">
        <span className="chip info mono">{auth.shell || 'shell'}</span>
        {server && (
          <span className="chip mono" title={server.isLocal ? '本机终端' : server.ip}>
            {server.isLocal ? '本机' : 'SSH'} · {server.name}
          </span>
        )}
        {currentStatus?.session && (
          <span className="chip mono" title="工作目录">{currentStatus.session.cwd}</span>
        )}
        <span className={`chip ${currentStatus?.status === 'open' ? 'ok' : currentStatus?.status === 'connecting' ? 'warn' : 'crit'}`}>
          <span className={`dot ${currentStatus?.status === 'open' ? 'ok' : currentStatus?.status === 'connecting' ? 'warn' : 'crit'}`} />
          {statusLabel(currentStatus?.status)}
        </span>
        {currentStatus?.session && (
          <span className="chip mono">
            {currentStatus.session.cols}×{currentStatus.session.rows}
          </span>
        )}

        <div className="flex1" />

        {QUICK_COMMANDS.map((q) => (
          <button key={q.command} className="btn sm ghost" title={q.command}
            onClick={() => apis.current.get(active)?.send(q.command, true)}>
            {q.label}
          </button>
        ))}

        <div style={{ width: 1, height: 20, background: 'var(--border)' }} />
        <button className="btn sm" onClick={() => apis.current.get(active)?.clear()}>清屏</button>
        <button className="btn sm" onClick={() => apis.current.get(active)?.reconnect()}>
          <IconRefresh /> 重连
        </button>
        <button className="btn sm primary" onClick={addTab}><IconPlus /> 新建</button>
      </div>

      <div className="term-tabs" role="tablist">
        {tabs.map((tab, index) => {
          const id = tab.id;
          // 未挂载的标签页（刷新后未点击过）会话仍保留在服务端，
          // 用中性灰点 + 提示表示「待恢复」，避免误读为连接异常。
          const mounted = everVisible.current.has(id);
          const status = statuses.current.get(id)?.status;
          const dot = status === 'open' ? 'ok'
            : status === 'exited' ? 'crit'
              : mounted ? 'warn' : '';
          const hint = !mounted && tab.sessionId
            ? '会话保留在服务端，点击标签页恢复'
            : undefined;
          return (
            <div key={id} className={`term-tab ${id === active ? 'active' : ''}`} title={hint}>
              <button
                type="button"
                role="tab"
                aria-selected={id === active}
                className="term-tab-main"
                title={hint}
                onClick={() => setActive(id)}
              >
                <span className={`dot ${dot}`} />
                终端 {index + 1}
              </button>
              {tabs.length > 1 && (
                <button
                  type="button"
                  className="term-tab-close"
                  title="关闭此终端"
                  aria-label={`关闭终端 ${id}`}
                  onClick={() => closeTab(id)}
                >
                  <IconClose size={12} />
                </button>
              )}
            </div>
          );
        })}
        {tabs.length === 0 && <span className="muted" style={{ fontSize: 12 }}>无活动终端</span>}
      </div>

      <div className="term-body">
        {tabs.map((tab) => (
          <div key={tab.id} className="term-stage" style={{ display: tab.id === active ? 'block' : 'none' }}>
            {everVisible.current.has(tab.id) && (
              <TerminalView
                tabId={tab.id}
                serverId={serverId}
                initialSessionId={tab.sessionId}
                visible={tab.id === active}
                onApi={(api) => register(tab.id, api)}
                onStatus={(value) => publish(tab.id, value)}
                onSessionId={(sessionId) => bindSession(tab.id, sessionId)}
              />
            )}
          </div>
        ))}
        {tabs.length === 0 && (
          <div className="term-stage">
            <Empty>
              所有终端已关闭，点击「新建」开启一个 Shell 会话。
            </Empty>
          </div>
        )}
      </div>
    </>
  );
}

function statusLabel(status?: Status) {
  switch (status) {
    case 'open': return '已连接';
    case 'connecting': return '连接中';
    case 'exited': return 'Shell 已退出';
    case 'closed': return '已断开';
    case 'error': return '连接失败';
    default: return '未连接';
  }
}

/** 复制文本：优先 Clipboard API，非安全上下文（http）回退 execCommand。 */
function copyText(text: string): void {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).catch(() => undefined);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand('copy');
  } catch {
    /* ignore */
  }
  document.body.removeChild(area);
}

interface TerminalViewProps {
  tabId: number;
  serverId: number | null;
  initialSessionId: string | null;
  visible: boolean;
  onApi: (api: TerminalApi | null) => void;
  onStatus: (value: { status: Status; session?: SessionInfo }) => void;
  onSessionId: (sessionId: string | null) => void;
}

function TerminalView({
  tabId, serverId, initialSessionId, visible, onApi, onStatus, onSessionId,
}: TerminalViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<SessionInfo | null>(null);
  const sessionIdRef = useRef<string | null>(initialSessionId);
  const disposedRef = useRef(false);
  // 当前输入行的输入块栈：Ctrl+Z 按块撤销（发送等量退格）。
  const inputStackRef = useRef<string[]>([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    disposedRef.current = false;
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
      fontSize: 13.5,
      lineHeight: 1.25,
      letterSpacing: 0.2,
      scrollback: 8000,
      allowProposedApi: true,
      theme: THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    // Ctrl+C：有选区时复制选中文本，否则仍向 Shell 发送 SIGINT；
    // Ctrl+V：优先读剪贴板写入输入流，非安全上下文回退浏览器默认粘贴。
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey || event.shiftKey || event.altKey
        || event.metaKey) {
        return true;
      }
      if (event.key === 'c' || event.key === 'C') {
        if (term.hasSelection()) {
          copyText(term.getSelection());
          event.preventDefault();
          return false;
        }
        return true;
      }
      if (event.key === 'v' || event.key === 'V') {
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          navigator.clipboard.readText().then((text) => {
            if (!text) return;
            const socket = socketRef.current;
            if (socket && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'input', data: text }));
            }
          }).catch(() => undefined);
          event.preventDefault();
          return false;
        }
        // 非安全上下文（http）没有剪贴板读取权限：放弃 xterm 的按键处理
        // （否则 Ctrl+V 会被当成 ^V 控制字符发送），且不阻止默认行为，
        // 让浏览器触发 paste 事件落到 xterm 的隐藏输入框完成粘贴。
        return false;
      }
      if (event.key === 'z' || event.key === 'Z') {
        // 撤销输入：弹出最近一个输入块并发送等量退格（不再发送 SIGTSTP）。
        const chunk = inputStackRef.current.pop();
        if (chunk) {
          const socket = socketRef.current;
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'input', data: '\x7f'.repeat(chunk.length) }));
          }
        }
        event.preventDefault();
        return false;
      }
      return true;
    });

    try {
      fit.fit();
    } catch {
      /* host may be hidden on first paint */
    }

    // A re-attached shell replays its own screen, so only greet fresh sessions.
    if (!initialSessionId) {
      term.writeln('\x1b[38;5;39mServer System Terminal\x1b[0m — 回车执行，Ctrl+C 复制选区 / Ctrl+V 粘贴 / Ctrl+Z 撤销输入，Ctrl+D 或 exit 退出。');
    } else {
      term.writeln('\x1b[36m[正在恢复会话，回放历史输出…]\x1b[0m');
    }

    // Every connection gets a generation id. Callbacks from a superseded socket
    // must not touch shared state - otherwise the old socket's onclose would
    // null out socketRef after a reconnect and silently swallow all further input.
    let generation = 0;
    let retries = 0;
    let retryTimer: number | null = null;
    let exited = false;
    let expired = false;
    let warnedOffline = false;
    // 回放输出先短暂缓冲再一次性写入，保证「正在恢复会话」提示先停留在屏幕上。
    let replayBuffer: Uint8Array[] = [];
    let replayTimer: number | null = null;
    let replayDone = false;
    const flushReplay = () => {
      if (replayTimer !== null) {
        window.clearTimeout(replayTimer);
        replayTimer = null;
      }
      if (replayBuffer.length) {
        for (const chunk of replayBuffer) term.write(chunk);
        replayBuffer = [];
      }
      replayDone = true;
    };

    const connect = () => {
      if (disposedRef.current) return;
      generation += 1;
      const gen = generation;
      const isCurrent = () => !disposedRef.current && gen === generation;

      const dims = safeDims(fit);
      onStatus({ status: 'connecting', session: sessionRef.current ?? undefined });
      const socket = new WebSocket(terminalUrl(
        dims.cols, dims.rows, serverId, sessionIdRef.current));
      socket.binaryType = 'arraybuffer';
      socketRef.current = socket;

      socket.onopen = () => {
        if (!isCurrent()) return;
        retries = 0;
        warnedOffline = false;
        onStatus({ status: 'open', session: sessionRef.current ?? undefined });
        term.focus();
      };

      socket.onmessage = (event) => {
        if (!isCurrent()) return;
        if (typeof event.data === 'string') {
          let message: { type: string; data?: SessionInfo; code?: number; message?: string };
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (message.type === 'session' && message.data) {
            sessionRef.current = message.data;
            sessionIdRef.current = message.data.id;
            onSessionId(message.data.id);
            onStatus({ status: 'open', session: message.data });
          } else if (message.type === 'expired') {
            // The shell was closed or timed out while the page was away.
            flushReplay();
            expired = true;
            sessionRef.current = null;
            sessionIdRef.current = null;
            onSessionId(null);
            term.writeln('\r\n\x1b[33m[原会话已结束，正在创建新的 Shell…]\x1b[0m');
          } else if (message.type === 'exit') {
            flushReplay();
            exited = true;
            sessionIdRef.current = null;
            onSessionId(null);
            term.writeln(`\r\n\x1b[33m[Shell 已退出，code=${message.code ?? 0}。点击「重连」或「新建」开启新会话]\x1b[0m`);
            onStatus({ status: 'exited', session: sessionRef.current ?? undefined });
          } else if (message.type === 'error') {
            flushReplay();
            exited = true;
            term.writeln(`\r\n\x1b[31m[错误] ${message.message}\x1b[0m`);
            onStatus({ status: 'error', session: sessionRef.current ?? undefined });
          }
          return;
        }
        const chunk = new Uint8Array(event.data as ArrayBuffer);
        if (replayDone) {
          term.write(chunk);
        } else {
          replayBuffer.push(chunk);
          if (replayTimer !== null) window.clearTimeout(replayTimer);
          replayTimer = window.setTimeout(flushReplay, 180);
        }
      };
      socket.onerror = () => {
        if (isCurrent()) onStatus({ status: 'error', session: sessionRef.current ?? undefined });
      };

      socket.onclose = () => {
        if (!isCurrent()) return;
        flushReplay();
        if (socketRef.current === socket) socketRef.current = null;
        if (disposedRef.current) return;

        if (exited) {
          onStatus({ status: 'exited', session: sessionRef.current ?? undefined });
          return;
        }

        if (expired) {
          expired = false;
          retries = 0;
          retryTimer = window.setTimeout(connect, 150);
          return;
        }

        onStatus({ status: 'closed', session: sessionRef.current ?? undefined });
        if (retries >= 3) {
          term.writeln('\r\n\x1b[31m[连接已断开，自动重连失败。请点击「重连」]\x1b[0m');
          return;
        }
        retries += 1;
        term.writeln(`\r\n\x1b[33m[连接断开，${retries}/3 次自动重连…]\x1b[0m`);
        retryTimer = window.setTimeout(connect, Math.min(6000, 700 * retries));
      };
    };
    connect();

    const dataSub = term.onData((data) => {
      const socket = socketRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'input', data }));
        trackInput(data);
        return;
      }
      // Surface the dropped keystroke instead of losing it silently.
      if (!warnedOffline) {
        warnedOffline = true;
        term.writeln('\r\n\x1b[31m[终端未连接，输入已丢弃]\x1b[0m');
      }
    });

    // 记录输入块供 Ctrl+Z 撤销：回车清空；退格回退一块；
    // 方向键等控制序列会移动光标，撤销不再安全，直接清空。
    const trackInput = (data: string) => {
      const stack = inputStackRef.current;
      if (data === '\r' || data === '\n') {
        stack.length = 0;
        return;
      }
      if (data === '\x7f') {
        if (stack.length) {
          const last = stack[stack.length - 1];
          if (last.length > 1) stack[stack.length - 1] = last.slice(0, -1);
          else stack.pop();
        }
        return;
      }
      if (/^[ -~\u00a0-\uffff]+$/.test(data)) {
        stack.push(data);
        if (stack.length > 200) stack.shift();
        return;
      }
      stack.length = 0;
    };

    const sendResize = () => {
      const socket = socketRef.current;
      const dims = safeDims(fit);
      if (socket && socket.readyState === WebSocket.OPEN && dims.cols > 0) {
        socket.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
        if (sessionRef.current) {
          sessionRef.current = { ...sessionRef.current, cols: dims.cols, rows: dims.rows };
        }
      }
    };

    const observer = new ResizeObserver(() => {
      if (!host.clientWidth || !host.clientHeight) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      sendResize();
    });
    observer.observe(host);

    onApi({
      send: (text, enter = false) => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          term.writeln('\r\n\x1b[31m[终端未连接]\x1b[0m');
          return;
        }
        socket.send(JSON.stringify({ type: 'input', data: enter ? `${text}\r` : text }));
        if (enter) inputStackRef.current.length = 0;
        else trackInput(text);
        term.focus();
      },
      clear: () => term.clear(),
      reconnect: () => {
        // Invalidate the outgoing socket before closing it so its onclose cannot
        // clear socketRef behind the new connection's back.
        generation += 1;
        if (retryTimer !== null) {
          window.clearTimeout(retryTimer);
          retryTimer = null;
        }
        const old = socketRef.current;
        socketRef.current = null;
        exited = false;
        retries = 0;
        warnedOffline = false;
        replayBuffer = [];
        replayDone = false;
        if (replayTimer !== null) {
          window.clearTimeout(replayTimer);
          replayTimer = null;
        }
        term.writeln('\r\n\x1b[36m[重新连接…]\x1b[0m');
        try {
          old?.close();
        } catch {
          /* already closed */
        }
        connect();
      },
      focus: () => term.focus(),
      close: () => {
        // Ask the server to terminate this shell (used when the tab is closed).
        const socket = socketRef.current;
        try {
          socket?.send(JSON.stringify({ type: 'close' }));
        } catch {
          /* socket already gone */
        }
        disposedRef.current = true;
        try {
          socket?.close();
        } catch {
          /* already closed */
        }
      },
    });

    return () => {
      disposedRef.current = true;
      generation += 1;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (replayTimer !== null) window.clearTimeout(replayTimer);
      observer.disconnect();
      dataSub.dispose();
      onApi(null);
      const socket = socketRef.current;
      socketRef.current = null;
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, serverId]);

  useEffect(() => {
    if (!visible) return;
    const fit = fitRef.current;
    const host = hostRef.current;
    if (!fit || !host) return;
    const timer = window.setTimeout(() => {
      try {
        fit.fit();
      } catch {
        return;
      }
      const socket = socketRef.current;
      const dims = safeDims(fit);
      if (socket && socket.readyState === WebSocket.OPEN && dims.cols > 0) {
        socket.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
      }
      const term = termRef.current;
      if (term) {
        // 隐藏期间的绘制可能残留错乱，显示后强制整屏重绘。
        term.refresh(0, Math.max(0, term.rows - 1));
        term.focus();
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [visible]);

  return <div className="term-host" ref={hostRef} />;
}

function safeDims(fit: FitAddon): { cols: number; rows: number } {
  try {
    const dims = fit.proposeDimensions();
    if (dims && dims.cols > 0 && dims.rows > 0) return { cols: dims.cols, rows: dims.rows };
  } catch {
    /* ignore */
  }
  return { cols: 80, rows: 24 };
}
