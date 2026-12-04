import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconRefresh, IconSearch, IconStop } from '../components/Icons';
import { Bar, Chip, Empty, Panel, Stat } from '../components/ui';
import { Select } from '../components/Select';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { can } from '../lib/access';
import { pref, savePrefs } from '../lib/prefs';
import {
  formatBytes, formatClock, formatDuration, formatNumber, levelOf, truncate,
} from '../lib/format';
import type { AuthStatus, ProcessInfo, ServerOption, Snapshot } from '../lib/types';

type SortKey = 'cpu' | 'memory';

export default function ProcessesPage({
  snapshot,
  auth,
  serverId,
  server,
}: {
  snapshot: Snapshot | null;
  auth: AuthStatus;
  serverId: number | null;
  server?: ServerOption | null;
}) {
  const toast = useToast();
  const [rows, setRows] = useState<ProcessInfo[]>([]);
  const [byStatus, setByStatus] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [details, setDetails] = useState(true);
  const [scanSeconds, setScanSeconds] = useState(0);
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const [sort, setSort] = useState<SortKey>(() => pref<SortKey>(auth, 'processes.sort', 'cpu'));
  const [limit, setLimit] = useState<number>(() => pref(auth, 'processes.limit', 100));
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(
    () => pref(auth, 'processes.autoRefresh', true));

  const changeSort = (next: SortKey) => {
    setSort(next);
    savePrefs({ 'processes.sort': next });
  };
  const changeLimit = (next: number) => {
    setLimit(next);
    savePrefs({ 'processes.limit': next });
  };
  const changeAutoRefresh = (next: boolean) => {
    setAutoRefresh(next);
    savePrefs({ 'processes.autoRefresh': next });
  };

  const [target, setTarget] = useState<ProcessInfo | null>(null);
  const [mode, setMode] = useState<'term' | 'kill'>('term');
  const [includeChildren, setIncludeChildren] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const lastError = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!serverId) {
      setLoading(false);
      return;
    }
    try {
      const data = await api.processes(sort, limit, serverId);
      setRows(data.processes);
      setByStatus(data.byStatus);
      setTotal(data.total);
      setDetails(data.details);
      setScanSeconds(data.scanSeconds);
      setScannedAt(data.scannedAt);
      lastError.current = null;
    } catch (err) {
      const message = (err as Error).message;
      // Auto refresh would otherwise repeat the same toast every few seconds.
      if (lastError.current !== message) {
        lastError.current = message;
        toast({ tone: 'err', title: '获取进程列表失败', message });
      }
    } finally {
      setLoading(false);
    }
  }, [sort, limit, toast, serverId]);

  const scanInterval = Math.max(2000, (snapshot?.environment.processInterval ?? 5) * 1000);
  useEffect(() => {
    load();
    if (!autoRefresh) return;
    const timer = window.setInterval(load, scanInterval);
    return () => window.clearInterval(timer);
  }, [load, autoRefresh, scanInterval]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((p) =>
      [String(p.pid), p.name, p.username, p.cmdline, p.exe].some((f) => f?.toLowerCase().includes(q)),
    );
  }, [rows, query]);

  const doKill = async () => {
    if (!target) return;
    setBusy(true);
    setDialogError(null);
    try {
      const result = await api.killProcess(
        target.pid, { force: mode === 'kill', tree: includeChildren }, serverId);
      toast({
        tone: 'ok',
        title: `已发送 ${result.signal ?? 'TERM'} → PID ${target.pid}`,
        message: result.exited === false ? '进程未在超时内退出，可尝试「强制终止」' : `${target.name} 已停止`,
      });
      setTarget(null);
      await load();
    } catch (err) {
      const message = (err as Error).message;
      setDialogError(message);
      toast({ tone: 'err', title: `停止 PID ${target.pid} 失败`, message });
    } finally {
      setBusy(false);
    }
  };

  const maxCpu = Math.max(1, ...rows.map((r) => r.cpuPercent));

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>进程管理</h1>
          <p>
            {server ? `${server.name} · ${server.isLocal ? '本机' : server.ip} · ` : ''}
            共 {formatNumber(total)} 个进程 · 每 {(scanInterval / 1000).toFixed(0)}s 全量扫描
            {scanSeconds > 0 && ` · 单次耗时 ${(scanSeconds * 1000).toFixed(0)} ms`}
            {scannedAt && ` · 上次 ${formatClock(scannedAt)}`}
          </p>
        </div>
        <div className="flex1" />
        {server && (
          <Chip tone={server.status === 'online' ? 'ok' : server.status === 'error' ? 'crit' : ''}
            title={`服务器状态：${server.status}`}>
            <span className={`dot ${server.status === 'online' ? 'ok' : server.status === 'error' ? 'crit' : ''}`} />
            {server.name}
          </Chip>
        )}
        <label className="check">
          <input type="checkbox" checked={autoRefresh} onChange={(e) => changeAutoRefresh(e.target.checked)} />
          自动刷新
        </label>
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
      </div>

      {!auth.processControlEnabled && (
        <div className="alert warn">
          进程控制已被禁用，仅可查看。
        </div>
      )}

      {!details && (
        <div className="alert info">
          当前平台未采集「状态 / 线程数」，Linux 环境正常显示。
        </div>
      )}

      <div className="grid cols-5">
        <Panel title="进程总数">
          <Stat value={formatNumber(total)} hint={`每 ${(scanInterval / 1000).toFixed(0)}s 扫描一次`} />
        </Panel>
        {details ? (
          <>
            <Panel title="运行中">
              <Stat value={formatNumber(byStatus.running ?? 0)} level="ok" hint="running" />
            </Panel>
            <Panel title="睡眠">
              <Stat value={formatNumber(byStatus.sleeping ?? 0)} hint="sleeping / idle" />
            </Panel>
            <Panel title="停止">
              <Stat value={formatNumber(byStatus.stopped ?? 0)} level="warn" hint="stopped" />
            </Panel>
            <Panel title="僵尸">
              <Stat value={formatNumber(byStatus.zombie ?? 0)}
                level={(byStatus.zombie ?? 0) > 0 ? 'crit' : 'ok'} hint="zombie" />
            </Panel>
          </>
        ) : (
          <>
            <Panel title="扫描耗时">
              <Stat value={(scanSeconds * 1000).toFixed(0)} unit="ms" hint="单次全量扫描" />
            </Panel>
            <Panel title="上次扫描">
              <Stat value={formatClock(scannedAt)} small hint="数据新鲜度" />
            </Panel>
            <Panel title="当前展示">
              <Stat value={formatNumber(rows.length)}
                hint={`按 ${sort === 'cpu' ? 'CPU' : '内存'} 排序 · Top ${limit}`} />
            </Panel>
            <Panel title="状态 / 线程">
              <Stat value="未采集" small hint="当前平台跳过，见上方说明" />
            </Panel>
          </>
        )}
      </div>

      <Panel
        title="进程列表"
        subtitle={query ? `匹配 ${filtered.length} / ${rows.length}` : `Top ${rows.length}`}
        flush
        right={
          <div className="row" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 5 }}>
              <IconSearch size={14} />
              <input
                className="text"
                style={{ width: 210, padding: '5px 10px' }}
                placeholder="搜索名称 / PID / 用户 / 命令行"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Select
              size="sm"
              value={String(limit)}
              ariaLabel="进程数量"
              options={[30, 100, 300, 500].map((n) => ({ value: String(n), label: `Top ${n}` }))}
              onChange={(value) => changeLimit(Number(value))}
            />
            <div className="seg">
              <button className={sort === 'cpu' ? 'active' : ''} onClick={() => changeSort('cpu')}>按 CPU</button>
              <button className={sort === 'memory' ? 'active' : ''} onClick={() => changeSort('memory')}>按内存</button>
            </div>
          </div>
        }
      >
        {filtered.length === 0 ? (
          <Empty>{loading ? '加载中…' : '没有匹配的进程'}</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 'calc(100vh - 380px)' }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">PID</th>
                  <th>名称</th>
                  <th>用户</th>
                  {details && <th>状态</th>}
                  <th className="num" style={{ width: 130 }}>CPU</th>
                  <th className="num" style={{ width: 130 }}>内存</th>
                  <th className="num">RSS</th>
                  {details && <th className="num">线程</th>}
                  <th>启动</th>
                  <th className="opt-wide">命令行</th>
                  <th className="sticky-col" style={{ width: 96 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
                  <tr key={p.pid}>
                    <td className="num muted">{p.pid}</td>
                    <td className="mono" title={p.exe}>{truncate(p.name, 26)}</td>
                    <td className="muted">{truncate(p.username, 16)}</td>
                    {details && (
                      <td>
                        <Chip tone={p.status === 'running' ? 'ok' : p.status === 'zombie' ? 'crit' : ''}>
                          {p.status ?? '—'}
                        </Chip>
                      </td>
                    )}
                    <td className="num">
                      <div className="row" style={{ gap: 7, justifyContent: 'flex-end' }}>
                        <span className={`level-${levelOf(p.cpuPercent, 60, 90)}`}>{p.cpuPercent.toFixed(1)}%</span>
                        <div style={{ width: 46 }}><Bar value={(p.cpuPercent / maxCpu) * 100} thin level={levelOf(p.cpuPercent, 60, 90)} /></div>
                      </div>
                    </td>
                    <td className="num">
                      <div className="row" style={{ gap: 7, justifyContent: 'flex-end' }}>
                        <span>{p.memoryPercent.toFixed(1)}%</span>
                        <div style={{ width: 46 }}><Bar value={p.memoryPercent} thin warn={40} crit={70} /></div>
                      </div>
                    </td>
                    <td className="num muted">{formatBytes(p.memoryRss)}</td>
                    {details && <td className="num muted">{p.numThreads ?? '—'}</td>}
                    <td className="mono muted">{formatClock(p.createTime)}</td>
                    <td className="cmd opt-wide" title={p.cmdline}>{truncate(p.cmdline, 80)}</td>
                    <td className="sticky-col">
                      <button
                        className="btn sm danger"
                        disabled={!auth.processControlEnabled || !can(auth, 'process.stop') || p.pid <= 1}
                        title={can(auth, 'process.stop') ? '停止该进程' : '缺少「终止系统进程」权限'}
                        onClick={() => {
                          setTarget(p);
                          setMode('term');
                          setDialogError(null);
                        }}
                      >
                        <IconStop /> 停止
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <ConfirmDialog
        open={!!target}
        title="停止进程"
        description="请核对进程信息，确认后再执行终止。"
        busy={busy}
        error={dialogError}
        mode={mode}
        onModeChange={(m) => setMode(m as 'term' | 'kill')}
        modes={[
          { id: 'term', title: '优雅终止 (SIGTERM)', hint: '允许进程捕获信号并清理资源后退出' },
          { id: 'kill', title: '强制终止 (SIGKILL)', hint: '立即杀死，进程无法拦截，未保存的数据会丢失' },
        ]}
        fields={target ? [
          { label: 'PID', value: target.pid },
          { label: '名称', value: target.name },
          { label: '用户', value: target.username },
          { label: '状态', value: target.status ?? '未采集' },
          { label: 'CPU', value: `${target.cpuPercent.toFixed(1)}%` },
          { label: '内存', value: `${formatBytes(target.memoryRss)} (${target.memoryPercent.toFixed(1)}%)` },
          { label: '运行时长', value: target.createTime ? formatDuration(Date.now() / 1000 - target.createTime) : '—' },
          { label: '可执行文件', value: truncate(target.exe, 120) },
          { label: '命令行', value: truncate(target.cmdline, 160) },
        ] : []}
        extra={
          <label className="check">
            <input type="checkbox" checked={includeChildren} onChange={(e) => setIncludeChildren(e.target.checked)} />
            同时终止其子进程
          </label>
        }
        onCancel={() => !busy && setTarget(null)}
        onConfirm={doKill}
      />
    </div>
  );
}
