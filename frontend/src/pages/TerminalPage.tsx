import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconClose, IconPlus, IconRefresh } from '../components/Icons';
import { Empty } from '../components/ui';
import { terminalUrl } from '../lib/api';
import type { AuthStatus, ServerOption } from '../lib/types';

export interface TerminalApi {
  send: (text: string, enter?: boolean) => void;
  clear: () => void;
  reconnect: () => void;
  focus: () => void;
}

interface SessionInfo {
  id: string;
  command: string;
  cwd: string;
  cols: number;
  rows: number;
  mode?: 'container' | 'host';
}

type TerminalMode = 'container' | 'host';

interface TermTab {
  id: number;
  mode: TerminalMode;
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

export default function TerminalPage({
  auth, serverId, server,
}: { auth: AuthStatus; serverId: number | null; server?: ServerOption | null }) {
  const [tabs, setTabs] = useState<TermTab[]>(() => [{ id: 1, mode: 'container' }]);
  const [active, setActive] = useState<number>(1);
  const [confirmHost, setConfirmHost] = useState(false);
  const apis = useRef(new Map<number, TerminalApi>());
  const statuses = useRef(new Map<number, { status: Status; session?: SessionInfo }>());
  const [, forceRender] = useState(0);
  const serverRef = useRef<number | null>(serverId);

  // Terminals are bound to one machine: switching servers starts a clean set.
  useEffect(() => {
    if (serverRef.current === serverId) return;
    serverRef.current = serverId;
    tabSeq += 1;
    setTabs([{ id: tabSeq, mode: 'container' }]);
    setActive(tabSeq);
    apis.current.clear();
    statuses.current.clear();
  }, [serverId]);

  const publish = useCallback((id: number, value: { status: Status; session?: SessionInfo }) => {
    statuses.current.set(id, value);
    forceRender((n) => n + 1);
  }, []);

  const register = useCallback((id: number, api: TerminalApi | null) => {
    if (api) apis.current.set(id, api);
    else apis.current.delete(id);
  }, []);

  const addTab = useCallback((mode: TerminalMode = 'container') => {
    tabSeq += 1;
    const id = tabSeq;
    setTabs((prev) => [...prev, { id, mode }]);
    setActive(id);
  }, []);

  const closeTab = useCallback((id: number) => {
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
  const activeTab = tabs.find((t) => t.id === active);
  const hostAllowed = auth.hostTerminalEnabled && auth.permissions.includes('terminal.host');

  return (
    <>
      <div className="term-toolbar">
        <span className="chip info mono">{auth.shell || 'shell'}</span>
        {server && <span className="chip mono" title={server.ip}>SSH · {server.name}</span>}
        {activeTab?.mode === 'host' && !serverId && <span className="chip crit">宿主机 root</span>}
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
        <button className="btn sm primary" onClick={() => addTab('container')}><IconPlus /> 新建</button>
        {!serverId && hostAllowed && (
          <button className="btn sm danger" title="以宿主机 root 身份执行命令"
            onClick={() => setConfirmHost(true)}>
            宿主机终端
          </button>
        )}
      </div>

      <div className="term-tabs" role="tablist">
        {tabs.map((tab) => {
          const id = tab.id;
          const status = statuses.current.get(id)?.status;
          return (
            <div key={id} className={`term-tab ${id === active ? 'active' : ''}`}>
              <button
                type="button"
                role="tab"
                aria-selected={id === active}
                className="term-tab-main"
                onClick={() => setActive(id)}
              >
                <span className={`dot ${status === 'open' ? 'ok' : status === 'exited' ? 'crit' : 'warn'}`} />
                {tab.mode === 'host' ? '宿主机' : '终端'} {id}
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
            <TerminalView
              tabId={tab.id}
              mode={tab.mode}
              serverId={serverId}
              visible={tab.id === active}
              onApi={(api) => register(tab.id, api)}
              onStatus={(value) => publish(tab.id, value)}
            />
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

      <ConfirmDialog
        open={confirmHost}
        title="打开宿主机终端"
        description="该终端会进入宿主机命名空间，等同于以 root 身份直接登录服务器。"
        fields={[
          { label: '执行身份', value: '宿主机 root' },
          { label: '可执行操作', value: '安装软件、启停服务、修改系统文件、管理 Docker' },
          { label: '风险提示', value: '误操作会直接影响宿主机，请确认当前账号可信' },
        ]}
        confirmText="打开宿主机终端"
        onCancel={() => setConfirmHost(false)}
        onConfirm={() => {
          setConfirmHost(false);
          addTab('host');
        }}
      />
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

interface TerminalViewProps {
  tabId: number;
  mode: TerminalMode;
  serverId: number | null;
  visible: boolean;
  onApi: (api: TerminalApi | null) => void;
  onStatus: (value: { status: Status; session?: SessionInfo }) => void;
}

function TerminalView({ tabId, mode, serverId, visible, onApi, onStatus }: TerminalViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<SessionInfo | null>(null);
  const disposedRef = useRef(false);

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

    try {
      fit.fit();
    } catch {
      /* host may be hidden on first paint */
    }

    term.writeln(mode === 'host'
      ? '\x1b[31m宿主机终端（root）\x1b[0m — 命令直接作用于宿主机，请谨慎操作。'
      : '\x1b[38;5;39mServer System Terminal\x1b[0m — 输入命令后回车执行，Ctrl+D 或 exit 退出。');

    // Every connection gets a generation id. Callbacks from a superseded socket
    // must not touch shared state - otherwise the old socket's onclose would
    // null out socketRef after a reconnect and silently swallow all further input.
    let generation = 0;
    let retries = 0;
    let retryTimer: number | null = null;
    let exited = false;
    let warnedOffline = false;

    const connect = () => {
      if (disposedRef.current) return;
      generation += 1;
      const gen = generation;
      const isCurrent = () => !disposedRef.current && gen === generation;

      const dims = safeDims(fit);
      onStatus({ status: 'connecting', session: sessionRef.current ?? undefined });
      const socket = new WebSocket(
        terminalUrl(dims.cols, dims.rows, serverId, serverId ? undefined : mode));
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
            onStatus({ status: 'open', session: message.data });
          } else if (message.type === 'exit') {
            exited = true;
            term.writeln(`\r\n\x1b[33m[Shell 已退出，code=${message.code ?? 0}。点击「重连」或「新建」开启新会话]\x1b[0m`);
            onStatus({ status: 'exited', session: sessionRef.current ?? undefined });
          } else if (message.type === 'error') {
            exited = true;
            term.writeln(`\r\n\x1b[31m[错误] ${message.message}\x1b[0m`);
            onStatus({ status: 'error', session: sessionRef.current ?? undefined });
          }
          return;
        }
        term.write(new Uint8Array(event.data as ArrayBuffer));
      };

      socket.onerror = () => {
        if (isCurrent()) onStatus({ status: 'error', session: sessionRef.current ?? undefined });
      };

      socket.onclose = () => {
        if (!isCurrent()) return;
        if (socketRef.current === socket) socketRef.current = null;
        if (disposedRef.current) return;

        if (exited) {
          onStatus({ status: 'exited', session: sessionRef.current ?? undefined });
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
        return;
      }
      // Surface the dropped keystroke instead of losing it silently.
      if (!warnedOffline) {
        warnedOffline = true;
        term.writeln('\r\n\x1b[31m[终端未连接，输入已丢弃]\x1b[0m');
      }
    });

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
        term.writeln('\r\n\x1b[36m[重新连接…]\x1b[0m');
        try {
          old?.close();
        } catch {
          /* already closed */
        }
        connect();
      },
      focus: () => term.focus(),
    });

    return () => {
      disposedRef.current = true;
      generation += 1;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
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
  }, [tabId, mode, serverId]);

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
      termRef.current?.focus();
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
