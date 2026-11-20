import { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamUrl } from '../lib/api';
import type { HistoryPoint, Snapshot } from '../lib/types';

// 兜底上限；实际以快照 environment.historySize（配置管理中的历史采样点数）为准。
const MAX_POINTS = 900;

/**
 * Payloads must carry every top-level section. An empty/partial object (for
 * example a disabled server that cannot be sampled) would crash the pages that
 * read `snapshot.disk.partitions` and friends, blanking the whole UI.
 */
function isSnapshot(value: unknown): value is Snapshot {
  const snap = value as Record<string, unknown> | null | undefined;
  return Boolean(snap && typeof snap === 'object'
    && snap.system && snap.cpu && snap.memory && snap.disk && snap.network && snap.gpu);
}

function snapshotError(value: unknown): string | null {
  const reason = (value as { error?: unknown } | null | undefined)?.error;
  return typeof reason === 'string' && reason ? reason : null;
}

export function toHistoryPoint(s: Snapshot): HistoryPoint {
  return {
    // 与服务端 _history_point 一致保留两位小数，便于按时间戳去重。
    ts: Math.round(s.ts * 100) / 100,
    cpu: s.cpu.percent,
    mem: s.memory.virtual.percent,
    swap: s.memory.swap.percent,
    load1: s.system.loadAverage?.[0] ?? null,
    cpuTemp: s.temperature.cpu,
    netUp: s.network.sendRate,
    netDown: s.network.recvRate,
    diskRead: s.disk.readRate,
    diskWrite: s.disk.writeRate,
    gpu: s.gpu.gpus.map((g) => ({
      index: g.index,
      util: g.utilization,
      memUtil: g.memoryUtilization,
      memUsed: g.memory.used,
      temp: g.temperature,
      power: g.power.draw,
    })),
  };
}

export interface MetricsState {
  snapshot: Snapshot | null;
  history: HistoryPoint[];
  connected: boolean;
  error: string | null;
  reconnects: number;
  refresh: () => void;
}

/**
 * Subscribes to /ws/stream. The server pushes a snapshot every refresh
 * interval; on connect it also replays its in-memory history so charts are
 * populated immediately instead of growing from empty.
 */
export function useMetrics(active = true, serverId?: number | null): MetricsState {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnects, setReconnects] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const attemptRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const maxPointsRef = useRef(MAX_POINTS);

  // Switching servers invalidates everything we know about the previous host.
  useEffect(() => {
    setSnapshot(null);
    setHistory([]);
    setError(null);
  }, [serverId]);

  const closeSocket = useCallback(() => {
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.onopen = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
    }
  }, []);

  useEffect(() => {
    if (!active) {
      closeSocket();
      return;
    }
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const socket = new WebSocket(streamUrl(serverId));
      socketRef.current = socket;

      socket.onopen = () => {
        if (disposed) return;
        attemptRef.current = 0;
        setConnected(true);
        setError(null);
      };

      socket.onmessage = (event) => {
        if (disposed) return;
        let message: { type: string; data?: unknown };
        try {
          message = JSON.parse(event.data as string);
        } catch {
          return;
        }
        if (message.type === 'history') {
          const points = (message.data as HistoryPoint[]) || [];
          const cap = maxPointsRef.current;
          setHistory(points.length > cap ? points.slice(points.length - cap) : points);
        } else if (message.type === 'snapshot') {
          if (!isSnapshot(message.data)) {
            // Keep the previous screen and surface the reason instead of throwing.
            const reason = snapshotError(message.data);
            if (reason) setError(reason);
            return;
          }
          const snap = message.data;
          setSnapshot(snap);
          const size = snap.environment?.historySize;
          if (typeof size === 'number' && size >= 1) maxPointsRef.current = Math.floor(size);
          const point = toHistoryPoint(snap);
          setHistory((prev) => {
            // 重连/订阅边界可能重复推送最后一个采样点：同时间戳替换而非累加。
            const base = prev.length && prev[prev.length - 1].ts === point.ts
              ? prev.slice(0, -1)
              : prev;
            const next = [...base, point];
            const cap = maxPointsRef.current;
            return next.length > cap ? next.slice(next.length - cap) : next;
          });
        }
      };

      socket.onerror = () => {
        if (!disposed) setError('指标流连接异常');
      };

      socket.onclose = () => {
        if (disposed) return;
        setConnected(false);
        attemptRef.current += 1;
        setReconnects(attemptRef.current);
        const delay = Math.min(15000, 800 * 2 ** Math.min(attemptRef.current, 5));
        timerRef.current = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      closeSocket();
    };
  }, [active, closeSocket, serverId]);

  const refresh = useCallback(() => {
    api.snapshot(serverId)
      .then((data) => {
        if (isSnapshot(data)) {
          setSnapshot(data);
          setError(null);
          return;
        }
        setError(snapshotError(data) ?? '无法读取服务器数据');
      })
      .catch((err) => setError((err as Error).message));
  }, [serverId]);

  return { snapshot, history, connected, error, reconnects, refresh };
}
