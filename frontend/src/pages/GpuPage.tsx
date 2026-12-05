import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AreaChart, ChartCard } from '../components/Chart';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconGpu, IconRefresh, IconStop } from '../components/Icons';
import { Bar, Chip, Empty, KeyValue, Panel, Stat } from '../components/ui';
import { SummaryCard, SummaryStat } from '../components/Summary';
import { useToast } from '../components/Toast';
import type { MetricsState } from '../hooks/useMetrics';
import {
  formatBytes, formatClock, formatDateTime, formatDuration, formatMiB, formatNumber,
  formatPercent, levelOf, truncate,
} from '../lib/format';
import { api } from '../lib/api';
import { can } from '../lib/access';
import { pref, savePrefs } from '../lib/prefs';
import type { AuthStatus, GpuDevice, GpuProcess, GpuProcessResponse, ServerOption } from '../lib/types';

const C = { util: '#4ade80', mem: '#a78bfa', temp: '#fb7185', power: '#fbbf24' };

type TaskFilter = 'all' | 'python' | 'other';

export default function GpuPage({
  metrics, auth, serverId, server,
}: {
  metrics: MetricsState;
  auth: AuthStatus;
  serverId: number | null;
  server?: ServerOption | null;
}) {
  const { snapshot, history } = metrics;
  const toast = useToast();

  const [data, setData] = useState<GpuProcessResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(0);
  const [target, setTarget] = useState<GpuProcess | null>(null);
  const [detail, setDetail] = useState<GpuProcess | null>(null);
  const [mode, setMode] = useState<'term' | 'kill'>('term');
  const [includeChildren, setIncludeChildren] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [filter, setFilter] = useState<TaskFilter>(
    () => pref<TaskFilter>(auth, 'gpu.taskFilter', 'all'));

  const changeFilter = (next: TaskFilter) => {
    setFilter(next);
    savePrefs({ 'gpu.taskFilter': next });
  };
  const lastError = useRef<string | null>(null);

  // A different machine means a different set of GPUs.
  useEffect(() => { setSelected(0); }, [serverId]);

  const loadProcesses = useCallback(async () => {
    if (!serverId) return;
    try {
      setData(await api.gpuProcesses(serverId));
      lastError.current = null;
    } catch (err) {
      const message = (err as Error).message;
      // The task list polls; only surface a new error once instead of every tick.
      if (lastError.current !== message) {
        lastError.current = message;
        toast({ tone: 'err', title: '获取 GPU 任务失败', message });
      }
    } finally {
      setLoading(false);
    }
  }, [toast, serverId]);

  const canDetail = can(auth, 'gpu.detail');
  const canHistory = can(auth, 'gpu.history');
  const canTasks = can(auth, 'gpu.tasks');

  const interval = Math.max(2000, (snapshot?.environment.refreshInterval ?? 2) * 1000);
  useEffect(() => {
    if (!canTasks || !serverId) return;
    loadProcesses();
    const timer = window.setInterval(loadProcesses, interval);
    return () => window.clearInterval(timer);
  }, [loadProcesses, interval, canTasks, serverId]);

  const gpuState = snapshot?.gpu;
  const devices = gpuState?.gpus ?? [];
  const device: GpuDevice | undefined = devices.find((g) => g.index === selected) ?? devices[0];
  const memoryPercent = device?.memory.total
    ? ((device.memory.used ?? 0) / device.memory.total) * 100
    : null;

  const sharedProcesses = useMemo(() => {
    const all = data?.processes ?? [];
    return devices.length > 1 ? all.filter((p) => p.gpuIndex === device?.index) : all;
  }, [data, devices, device]);

  const pythonCount = useMemo(
    () => sharedProcesses.filter((p) => p.isPython).length, [sharedProcesses]);

  const processes = useMemo(() => {
    if (filter === 'python') return sharedProcesses.filter((p) => p.isPython);
    if (filter === 'other') return sharedProcesses.filter((p) => !p.isPython);
    return sharedProcesses;
  }, [sharedProcesses, filter]);

  const canStop = can(auth, 'gpu.task.stop');

  const totals = useMemo(() => {
    const memUsed = processes.reduce((sum, p) => sum + (p.usedMemoryMiB ?? 0), 0);
    return {
      count: processes.length,
      memUsed,
      hostCpu: processes.reduce((sum, p) => sum + (p.cpuPercent ?? 0), 0),
      hostRss: processes.reduce((sum, p) => sum + (p.memoryRss ?? 0), 0),
    };
  }, [processes]);

  const gpuSeries = useMemo(() => {
    const idx = device?.index ?? 0;
    const pick = <K extends keyof NonNullable<typeof history[number]['gpu'][number]>>(key: K) =>
      history.map((h) => (h.gpu.find((g) => g.index === idx)?.[key] as number | null) ?? null);
    return {
      ts: history.map((h) => h.ts),
      util: pick('util'),
      memUtil: pick('memUtil'),
      temp: pick('temp'),
      power: pick('power'),
      memUsed: pick('memUsed'),
    };
  }, [history, device]);

  const doKill = async () => {
    if (!target) return;
    setBusy(true);
    setDialogError(null);
    try {
      const result = await api.killGpuProcess(
        target.pid, { force: mode === 'kill', tree: includeChildren }, serverId);
      toast({
        tone: 'ok',
        title: `已发送 ${result.signal ?? 'TERM'} → PID ${target.pid}`,
        message: result.exited === false
          ? '进程未在超时内退出，可再次尝试「强制终止」'
          : `${target.processName} 已停止`,
      });
      setTarget(null);
      await loadProcesses();
    } catch (err) {
      const message = (err as Error).message;
      setDialogError(message);
      toast({ tone: 'err', title: `停止 PID ${target.pid} 失败`, message });
    } finally {
      setBusy(false);
    }
  };

  if (!snapshot) {
    if (metrics.error) {
      return (
        <div className="col" style={{ gap: 12 }}>
          <div className="alert crit">
            无法从服务器「{server?.name ?? '当前服务器'}」获取 GPU 数据：{metrics.error}
          </div>
          <div><button className="btn" onClick={metrics.refresh}>重新采集</button></div>
        </div>
      );
    }
    return <Empty>正在建立实时数据流…</Empty>;
  }
  if (!canDetail && !canHistory && !canTasks) {
    return <Empty>当前角色没有可查看的 GPU 模块，请联系管理员分配权限</Empty>;
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>GPU 看板</h1>
          <p>
            {server ? `${server.name} · ${server.isLocal ? '本机' : server.ip} · ` : ''}
            {gpuState?.available
              ? `驱动 ${gpuState.driver.driverVersion ?? '—'} · CUDA ${gpuState.driver.cudaVersion ?? '—'} · ${devices.length} 张卡`
              : gpuState?.reason ?? 'nvidia-smi 不可用'}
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
        {canTasks && (
          <button className="btn" onClick={loadProcesses}>
            <IconRefresh /> 刷新任务
          </button>
        )}
      </div>

      {devices.length > 1 && (canDetail || canHistory) && (
        <div className="gpu-picker">
          {devices.map((g) => {
            const memRatio = g.memory.total
              ? ((g.memory.used ?? 0) / g.memory.total) * 100
              : 0;
            return (
              <button
                key={g.index}
                type="button"
                className={`gpu-picker-item ${g.index === device?.index ? 'active' : ''}`}
                onClick={() => setSelected(g.index)}
                title={g.name ?? `GPU ${g.index}`}
              >
                <div className="gpu-picker-head">
                  <b>GPU {g.index}</b>
                  <span className="muted">{g.temperature === null ? '—' : `${g.temperature} °C`}</span>
                </div>
                <div className="gpu-picker-name">{g.name ?? '未知显卡'}</div>
                <Bar value={g.utilization ?? 0} thin />
                <div className="gpu-picker-stats">
                  <span>算力 {g.utilization === null ? '—' : `${g.utilization}%`}</span>
                  <span>显存 {memRatio ? `${memRatio.toFixed(0)}%` : '0%'}</span>
                  <span>{formatMiB(g.memory.used)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {!gpuState?.available && (
        <div className="alert warn">
          未检测到可用的 NVIDIA GPU：{gpuState?.reason ?? '未知原因'}。请确认目标服务器已安装 NVIDIA 驱动。
        </div>
      )}

      {!auth.processControlEnabled && (
        <div className="alert warn">
          进程控制已被禁用，仅可查看 GPU 任务。
        </div>
      )}

      {device && canDetail && (
          <div className="grid cols-4">
            <SummaryCard
              title={`GPU ${device.index} · 概览`}
              subtitle={device.name ?? '—'}
              value={device.utilization}
              label="算力占用"
              color={C.util}
              warn={85}
              crit={97}
              stats={<>
                <SummaryStat
                  label="显存占用"
                  value={formatPercent(device.memoryUtilization)}
                  bar={memoryPercent}
                  warn={80}
                  crit={93}
                />
                <SummaryStat
                  label="温度"
                  value={`${device.temperature ?? '—'} °C`}
                  level={levelOf(device.temperature ?? 0, 75, 88)}
                />
                <SummaryStat
                  label="功耗"
                  value={`${device.power.draw ?? '—'} W`}
                  hint={device.power.effectiveLimit ? `上限 ${device.power.effectiveLimit} W` : undefined}
                />
              </>}
              footer={<>
                <Chip>{device.pstate ?? '—'}</Chip>
                {device.fanSpeed !== null && <Chip>风扇 {device.fanSpeed}%</Chip>}
                <Chip>显存 {formatMiB(device.memory.used)}</Chip>
              </>}
            />

            <SummaryCard
              title="显存"
              subtitle={`${device.memory.used ?? '—'} / ${device.memory.total ?? '—'} MiB`}
              value={memoryPercent}
              label="已用比例"
              color={C.mem}
              warn={80}
              crit={93}
              stats={<>
                <SummaryStat label="已用" value={formatMiB(device.memory.used)} />
                <SummaryStat label="空闲" value={formatMiB(device.memory.free)} />
                <SummaryStat
                  label="显存温度"
                  value={`${device.memoryTemperature ?? '—'} °C`}
                />
              </>}
              footer={<>
                <Chip>总量 {formatMiB(device.memory.total)}</Chip>
                <Chip>带宽占用 {formatPercent(device.memoryUtilization)}</Chip>
              </>}
            />

            <Panel title="频率与 PCIe" subtitle={`状态 ${device.pstate ?? '—'}`}>
              <KeyValue
                items={[
                  ['Graphics', `${device.clocks.graphics ?? '—'} / ${device.clocks.maxGraphics ?? '—'} MHz`],
                  ['SM', `${device.clocks.sm ?? '—'} / ${device.clocks.maxSm ?? '—'} MHz`],
                  ['显存', `${device.clocks.memory ?? '—'} / ${device.clocks.maxMemory ?? '—'} MHz`],
                  ['PCIe 链路', `Gen ${device.pcie.genCurrent ?? '—'} × ${device.pcie.widthCurrent ?? '—'}`],
                  ['PCIe 上限', `Gen ${device.pcie.genMax ?? '—'} × ${device.pcie.widthMax ?? '—'}`],
                  ['风扇', device.fanSpeed !== null ? `${device.fanSpeed}%` : '不支持'],
                ]}
              />
            </Panel>

            <Panel title="健康与模式" subtitle={truncate(device.uuid ?? '', 30)}>
              <KeyValue
                items={[
                  ['总线', device.pciBusId ?? '—'],
                  ['计算模式', device.computeMode ?? '—'],
                  ['持久模式', device.persistenceMode ?? '—'],
                  ['ECC', device.ecc.mode ?? '不支持'],
                  ['ECC 错误', `${device.ecc.corrected ?? 0} 已纠正 / ${device.ecc.uncorrected ?? 0} 未纠正`],
                  ['编码器', `${device.encoderSessions ?? 0} 会话 · ${device.encoderFps ?? 0} FPS`],
                  ['VBIOS', device.vbiosVersion ?? '—'],
                  ['序列号', device.serial ?? '—'],
                ]}
              />
            </Panel>
          </div>
      )}

      {device && canHistory && (
          <div className="grid cols-2">
            <ChartCard
              title="利用率趋势"
              subtitle={`GPU ${device.index} · ${history.length} 个采样点`}
              legend={[
                { name: '算力', color: C.util, value: formatPercent(device.utilization) },
                { name: '显存带宽', color: C.mem, value: formatPercent(device.memoryUtilization) },
              ]}
            >
              <AreaChart height={130} max={100} unit="%" timeLabels={gpuSeries.ts}
                series={[
                  { name: '算力占用', color: C.util, data: gpuSeries.util },
                  { name: '显存带宽', color: C.mem, data: gpuSeries.memUtil, dashed: true },
                ]} />
            </ChartCard>

            <ChartCard title="显存占用趋势" subtitle={`已用 ${device.memory.used ?? '—'} MiB`}
              legend={[{ name: '显存', color: C.mem, value: formatMiB(gpuSeries.memUsed[gpuSeries.memUsed.length - 1] ?? null) }]}>
              <AreaChart height={120} timeLabels={gpuSeries.ts}
                max={device.memory.total ?? undefined}
                format={(v) => formatMiB(v)}
                series={[{ name: '显存(MiB)', color: C.mem, data: gpuSeries.memUsed }]} />
            </ChartCard>

            <ChartCard
              title="温度与功耗"
              style={{ gridColumn: '1 / -1' }}
              legend={[
                { name: '温度', color: C.temp, value: `${device.temperature ?? '—'}°C` },
                { name: '功耗', color: C.power, value: `${device.power.draw ?? '—'} W` },
              ]}
            >
              <AreaChart height={130} timeLabels={gpuSeries.ts}
                format={(v) => v.toFixed(1)}
                series={[
                  { name: '温度(°C)', color: C.temp, data: gpuSeries.temp },
                  { name: '功耗(W)', color: C.power, data: gpuSeries.power, dashed: true },
                ]} />
            </ChartCard>
          </div>
      )}

      {canTasks && device && (
            <Panel title="GPU 任务汇总">
              <div className="grid cols-2" style={{ gap: 12 }}>
                <Stat label="运行任务数" value={formatNumber(totals.count)} hint="占用 GPU 的进程" />
                <Stat label="显存合计" value={formatMiB(totals.memUsed || null)}
                  hint={device.memory.total ? `占 ${((totals.memUsed / device.memory.total) * 100).toFixed(1)}%` : undefined} />
                <Stat label="主机 CPU 合计" value={`${totals.hostCpu.toFixed(1)}%`} hint="这些进程在 CPU 上的占用" />
                <Stat label="主机内存合计" value={formatBytes(totals.hostRss)} hint="RSS 之和" />
              </div>
              {devices.length > 1 && (
                <div className="panel-sub" style={{ marginTop: 10 }}>
                  仅显示 GPU {device.index} 的任务
                </div>
              )}
            </Panel>
      )}

      {canTasks && (
      <Panel
        title="GPU 上的任务"
        subtitle={`共 ${processes.length} 个进程 · Python 任务 ${pythonCount} 个${data ? '' : ' · 加载中…'}`}
        flush
        right={
          <div className="row" style={{ gap: 8 }}>
            <div className="seg">
              <button className={filter === 'all' ? 'active' : ''} onClick={() => changeFilter('all')}>
                全部 {sharedProcesses.length}
              </button>
              <button className={filter === 'python' ? 'active' : ''} onClick={() => changeFilter('python')}>
                Python {pythonCount}
              </button>
              <button className={filter === 'other' ? 'active' : ''} onClick={() => changeFilter('other')}>
                其他 {sharedProcesses.length - pythonCount}
              </button>
            </div>
            <Chip tone={loading ? 'warn' : 'ok'}>{loading ? '加载中' : '已同步'}</Chip>
            <Chip>每 {(interval / 1000).toFixed(0)}s 刷新</Chip>
          </div>
        }
      >
        {processes.length === 0 ? (
          <Empty>{filter === 'all' ? '当前没有进程占用 GPU' : '该筛选条件下没有任务'}</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 460 }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">PID</th>
                  <th className="num">GPU</th>
                  <th>进程</th>
                  <th>用户</th>
                  <th className="num">显存</th>
                  <th className="num">CPU</th>
                  <th className="num">RSS</th>
                  <th>状态</th>
                  <th>启动时间</th>
                  <th className="opt-wide">命令行</th>
                  <th className="sticky-col" style={{ width: 96 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {processes.map((p) => (
                  <tr key={`${p.gpuIndex}-${p.pid}`} onClick={() => setDetail(p)}
                    style={{ cursor: 'pointer' }}>
                    <td className="num muted">{p.pid}</td>
                    <td className="num">{p.gpuIndex ?? '—'}</td>
                    <td className="mono">
                      <span className="proc-name">
                        {truncate(p.processName, 30)}
                        {p.isPython && <span className="tag python">Python</span>}
                      </span>
                    </td>
                    <td className="muted">{truncate(p.user ?? '—', 16)}</td>
                    <td className="num">{p.usedMemoryMiB !== null ? `${p.usedMemoryMiB} MiB` : '—'}</td>
                    <td className="num">{p.cpuPercent !== null ? `${p.cpuPercent.toFixed(1)}%` : '—'}</td>
                    <td className="num muted">{p.memoryRss ? formatBytes(p.memoryRss) : '—'}</td>
                    <td>
                      <Chip tone={p.running ? 'ok' : 'warn'}>
                        {p.running ? p.status ?? 'running' : '不可见'}
                      </Chip>
                    </td>
                    <td className="mono muted">{formatClock(p.createTime)}</td>
                    <td className="cmd opt-wide" title={p.cmdline ?? p.processName}>{truncate(p.cmdline ?? '', 70)}</td>
                    <td className="sticky-col">
                      <button
                        className="btn sm danger"
                        disabled={!auth.processControlEnabled || !canStop}
                        title={
                          !canStop ? '缺少「停止 GPU 任务」权限'
                            : auth.processControlEnabled ? '停止该任务' : '服务端已禁用进程控制'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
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
      )}

      <ConfirmDialog
        open={!!target}
        title="停止 GPU 任务"
        description="请确认要终止的进程，操作会立即影响正在运行的计算任务。"
        busy={busy}
        error={dialogError}
        mode={mode}
        onModeChange={(m) => setMode(m as 'term' | 'kill')}
        modes={[
          { id: 'term', title: '优雅终止 (SIGTERM)', hint: '请求进程自行退出，允许保存检查点，推荐优先使用' },
          { id: 'kill', title: '强制终止 (SIGKILL)', hint: '内核立即杀死进程，不可恢复，可能损坏未落盘的数据' },
        ]}
        fields={target ? [
          { label: 'PID', value: target.pid },
          { label: '进程名', value: target.processName },
          { label: '用户', value: target.user ?? '未知' },
          { label: 'GPU', value: target.gpuIndex !== null ? `GPU ${target.gpuIndex}` : '—' },
          { label: '占用显存', value: target.usedMemoryMiB !== null ? `${target.usedMemoryMiB} MiB` : '—' },
          { label: '运行时长', value: target.createTime ? formatDuration(Date.now() / 1000 - target.createTime) : '—' },
          { label: '启动于', value: formatDateTime(target.createTime) },
          { label: '命令行', value: truncate(target.cmdline || target.processName, 160) },
        ] : []}
        extra={
          <label className="check">
            <input type="checkbox" checked={includeChildren} onChange={(e) => setIncludeChildren(e.target.checked)} />
            同时终止其子进程（训练任务常派生 dataloader 等子进程）
          </label>
        }
        onCancel={() => !busy && setTarget(null)}
        onConfirm={doKill}
      />

      {detail && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDetail(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="任务详情">
            <div className="modal-head">
              <div className="modal-icon"><IconGpu size={18} /></div>
              <div>
                <h2>任务详情 · PID {detail.pid}</h2>
                <p>{detail.processName}</p>
              </div>
            </div>
            <div className="modal-body">
              <KeyValue items={[
                ['PID', detail.pid],
                ['GPU', detail.gpuIndex === null ? '—' : `GPU ${detail.gpuIndex}`],
                ['进程名', detail.processName],
                ['用户', detail.user ?? '—'],
                ['状态', detail.running ? (detail.status ?? 'running') : '不可见'],
                ['Python 任务', detail.isPython ? '是' : '否'],
                ['占用显存', detail.usedMemoryMiB !== null ? `${detail.usedMemoryMiB} MiB` : '—'],
                ['主机 CPU', detail.cpuPercent !== null ? `${detail.cpuPercent.toFixed(1)}%` : '—'],
                ['主机内存', detail.memoryRss ? formatBytes(detail.memoryRss) : '—'],
                ['内存占比', detail.memoryPercent !== null ? `${detail.memoryPercent.toFixed(1)}%` : '—'],
                ['线程数', detail.threads ?? '—'],
                ['启动于', formatDateTime(detail.createTime)],
                ['运行时长', detail.createTime
                  ? formatDuration(Date.now() / 1000 - detail.createTime) : '—'],
              ]} />
              <div className="field" style={{ marginTop: 12 }}>
                <span>完整命令行</span>
                <pre className="cmd-detail">{detail.cmdline || detail.processName}</pre>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setDetail(null)}>关闭</button>
              {canStop && auth.processControlEnabled && (
                <button className="btn danger" onClick={() => {
                  setTarget(detail);
                  setMode('term');
                  setDialogError(null);
                  setDetail(null);
                }}>
                  <IconStop /> 停止任务
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
