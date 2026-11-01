import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconCalendar, IconRefresh, IconRocket } from '../components/Icons';
import { Bar, Chip, Empty, Panel, Stat } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { can } from '../lib/access';
import {
  formatPercent, levelOf, truncate,
} from '../lib/format';
import type { AuthStatus, GpuApplication, GpuDevice, MyGpuOverview, Snapshot } from '../lib/types';

const STATUS_LABEL: Record<string, string> = {
  approved: '使用中',
  upcoming: '即将开始',
  pending: '等待审核',
  idle: '空闲',
};

function countdown(ms: number): string {
  if (ms <= 0) return '已结束';
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${days > 0 ? `${days} 天 ` : ''}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function timeText(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export default function MyGpuPage({
  auth,
  snapshot,
  serverId,
  onSwitchServer,
}: {
  auth: AuthStatus;
  snapshot: Snapshot | null;
  serverId: number | null;
  onSwitchServer?: (id: number) => void;
}) {
  const toast = useToast();
  const [data, setData] = useState<MyGpuOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  const [target, setTarget] = useState<{ app: GpuApplication; action: 'release' | 'withdraw' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.myOverview());
    } catch (err) {
      toast({ tone: 'err', title: '加载我的 GPU 失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const activeList = useMemo(() => {
    if (data?.activeList?.length) return data.activeList;
    return data?.active ? [data.active] : [];
  }, [data]);

  const activeServerCount = useMemo(
    () => new Set(activeList.map((app) => app.serverId)).size, [activeList]);

  // Reservations on the server selected in the top bar - when several GPUs are in
  // use there, the hero can show them one at a time.
  const localActive = useMemo(() => {
    const onServer = activeList.filter((app) => app.serverId === serverId);
    return onServer.length ? onServer : activeList;
  }, [activeList, serverId]);
  const [focusId, setFocusId] = useState<number | null>(null);

  // Prefer the reservation on the server currently selected in the top bar, so the
  // hero always matches the rest of the page; other servers stay in the list below.
  const focus = localActive.find((app) => app.id === focusId)
    ?? localActive[0]
    ?? data?.upcoming
    ?? data?.pending
    ?? null;
  const state = activeList.length ? 'approved' : data?.upcoming ? 'upcoming' : data?.pending ? 'pending' : 'idle';

  // Live GPU state of the *other* servers holding a reservation. Without this the
  // page shows blank metrics until the user switches the global server selector.
  const [liveByServer, setLiveByServer] = useState<Record<number, GpuDevice[] | null>>({});
  const otherServerIds = useMemo(() => Array.from(new Set(
    activeList
      .map((app) => app.serverId)
      .filter((id): id is number => typeof id === 'number' && id !== serverId),
  )).sort((a, b) => a - b), [activeList, serverId]);
  const otherKey = otherServerIds.join(',');

  useEffect(() => {
    if (!otherServerIds.length) {
      setLiveByServer({});
      return;
    }
    let disposed = false;
    const poll = async () => {
      const results = await Promise.allSettled(otherServerIds.map((id) => api.gpu(id)));
      if (disposed) return;
      const next: Record<number, GpuDevice[] | null> = {};
      results.forEach((result, index) => {
        next[otherServerIds[index]] = result.status === 'fulfilled' ? result.value.gpus : null;
      });
      setLiveByServer(next);
    };
    poll();
    const timer = window.setInterval(poll, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
    // otherKey is the stable identity of otherServerIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherKey]);

  /** Resolves live metrics for any server, not only the selected one. */
  const gpuOf = useCallback((sid: number | null, index: number | null | undefined) => {
    if (sid === null || index === null || index === undefined) return undefined;
    const gpus = sid === serverId ? snapshot?.gpu.gpus : liveByServer[sid];
    return gpus?.find((g) => g.index === index);
  }, [serverId, snapshot, liveByServer]);

  const live = gpuOf(focus?.serverId ?? null, focus?.gpuIndex);
  const liveReady = focus?.serverId === null || focus?.serverId === undefined
    ? true
    : focus.serverId === serverId
      ? Boolean(snapshot)
      : focus.serverId in liveByServer;

  const startMs = focus ? new Date(focus.startAt).getTime() : 0;
  const endMs = focus ? new Date(focus.endAt).getTime() : 0;
  const progress = activeList.length && endMs > startMs
    ? Math.max(0, Math.min(100, ((now - startMs) / (endMs - startMs)) * 100))
    : 0;
  const countdownMs = activeList.length ? endMs - now : data?.upcoming ? startMs - now : 0;

  const submitAction = async () => {
    if (!target) return;
    setBusy(true);
    setDialogError(null);
    try {
      if (target.action === 'release') {
        await api.releaseApplication(target.app.id);
        toast({ tone: 'ok', title: `申请 #${target.app.id} 已释放`, message: '资源已归还，可立即提交新的申请' });
      } else {
        await api.withdrawApplication(target.app.id);
        toast({ tone: 'ok', title: `申请 #${target.app.id} 已撤销`, message: '已撤回待审核申请，可重新提交' });
      }
      setTarget(null);
      await load();
    } catch (err) {
      const message = (err as Error).message;
      setDialogError(message);
      toast({ tone: 'err', title: '操作失败', message });
    } finally {
      setBusy(false);
    }
  };

  const stats = data?.stats;
  const noticeLines = (auth.application.notice || '').split('\n').filter((line) => line.trim());

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>我的 GPU</h1>
          <p>当前使用、剩余时间、实时状态与历史记录一目了然。</p>
        </div>
        <div className="flex1" />
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
        {can(auth, 'application.create') && (
          <button className="btn primary" onClick={() => { window.location.hash = '#/applications'; }}>
            <IconRocket size={15} /> 申请 GPU
          </button>
        )}
      </div>

      <section className={`mygpu-hero ${state}`}>
        <div className="mygpu-hero-head">
          <div className="mygpu-status">
            <span className={`dot ${state === 'approved' ? 'ok' : state === 'pending' ? 'warn' : ''}`} />
            {STATUS_LABEL[state]}
            {focus && <span className="mygpu-appid">申请 #{focus.id}</span>}
            {activeList.length > 1 && (
              <span className="mygpu-appid">
                同时使用 {activeServerCount} 台服务器 · {activeList.length} 张 GPU
              </span>
            )}
          </div>
          {focus ? (
            <div className="mygpu-countdown">
              <span>{activeList.length ? '剩余使用时间' : data?.upcoming ? '距离开始' : '审核状态'}</span>
              <b className="mono">
                {data?.pending && !activeList.length && !data?.upcoming
                  ? '等待管理员处理'
                  : countdown(countdownMs)}
              </b>
            </div>
          ) : (
            <Chip>暂无使用中的 GPU</Chip>
          )}
        </div>

        {focus ? (
          <>
            <div className="mygpu-title">
              <h2>GPU {focus.gpuIndex ?? '—'}</h2>
              <span>
                {focus.serverName
                  ? `${focus.serverName} · `
                  : focus.serverId === null
                    ? '旧记录（未关联服务器） · '
                    : ''}
                {live?.name ?? (
                  focus.serverId === null
                    ? '升级前的申请记录'
                    : liveReady ? '未检测到显卡信息' : '正在读取实时数据…'
                )}
              </span>
              {focus.serverId !== null && focus.serverId !== serverId && (
                <button className="btn sm" onClick={() => onSwitchServer?.(focus.serverId as number)}>
                  切换到该服务器
                </button>
              )}
            </div>

            {localActive.length > 1 && (
              <div className="mygpu-gpu-tabs" role="tablist" aria-label="本服务器正在使用的 GPU">
                {localActive.map((app) => {
                  const gpu = gpuOf(app.serverId, app.gpuIndex);
                  const selected = app.id === focus.id;
                  return (
                    <button
                      key={app.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      className={`mygpu-gpu-tab ${selected ? 'active' : ''}`}
                      onClick={() => setFocusId(app.id)}
                    >
                      <b>GPU {app.gpuIndex ?? '—'}</b>
                      <small className="mono">
                        {formatPercent(gpu?.utilization ?? null)} · 剩余 {countdown(new Date(app.endAt).getTime() - now)}
                      </small>
                    </button>
                  );
                })}
              </div>
            )}

            {activeList.length > 0 && (
              <div className="mygpu-progress">
                <Bar value={progress} thin warn={80} crit={95} />
                <div className="mygpu-progress-meta">
                  <span className="mono">{timeText(focus.startAt)}</span>
                  <span>{progress.toFixed(0)}%</span>
                  <span className="mono">{timeText(focus.endAt)}</span>
                </div>
              </div>
            )}

            <div className="mygpu-meta">
              <div>
                <span>使用时段</span>
                <b className="mono">{timeText(focus.startAt)} ~ {timeText(focus.endAt)}</b>
              </div>
              <div>
                <span>申请用途</span>
                <b title={focus.purpose}>{truncate(focus.purpose, 48)}</b>
              </div>
              <div>
                <span>审核信息</span>
                <b>{focus.reviewerName ?? '—'}{focus.reviewedAt ? ` · ${timeText(focus.reviewedAt)}` : ''}</b>
              </div>
              <div>
                <span>申请时间</span>
                <b className="mono">{timeText(focus.createdAt)}</b>
              </div>
            </div>

            <div className="mygpu-live">
              <div className="mygpu-live-item">
                <span>算力占用</span>
                <b className="mono">{formatPercent(live?.utilization ?? null)}</b>
              </div>
              <div className="mygpu-live-item">
                <span>显存</span>
                <b className="mono">{live ? `${live.memory.used ?? '—'} / ${live.memory.total ?? '—'} MiB` : '—'}</b>
              </div>
              <div className="mygpu-live-item">
                <span>温度</span>
                <b className={`mono level-${levelOf(live?.temperature ?? 0, 75, 88)}`}>
                  {live?.temperature ?? '—'} °C
                </b>
              </div>
              <div className="mygpu-live-item">
                <span>功耗</span>
                <b className="mono">{live?.power.draw ?? '—'} W</b>
              </div>
            </div>

            <div className="mygpu-actions">
              {can(auth, 'gpu.view') && (
                <button className="btn" onClick={() => {
                  // The GPU dashboard follows the server selected in the top bar.
                  if (focus.serverId && focus.serverId !== serverId) onSwitchServer?.(focus.serverId);
                  window.location.hash = '#/gpu';
                }}>
                  查看 GPU 任务
                </button>
              )}
              {data?.pending && !activeList.length && !data?.upcoming ? (
                <button className="btn danger" onClick={() => setTarget({ app: focus, action: 'withdraw' })}>
                  撤销申请
                </button>
              ) : (
                <button className="btn danger" onClick={() => setTarget({ app: focus, action: 'release' })}>
                  释放资源
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="mygpu-empty">
            <div className="mygpu-empty-icon"><IconRocket size={26} /></div>
            <h2>{loading ? '正在加载…' : '当前没有使用中的 GPU'}</h2>
            <p>
              提交申请并审核通过后（若已开启自动审核则立即通过），这里会显示实时状态、使用进度与倒计时。
            </p>
            <div className="mygpu-actions">
              <button className="btn primary" onClick={() => { window.location.hash = '#/applications'; }}>
                <IconRocket size={15} /> 去申请 GPU
              </button>
              <button className="btn" onClick={() => { window.location.hash = '#/schedule'; }}>
                <IconCalendar size={15} /> 查看 GPU 排期
              </button>
            </div>
          </div>
        )}
      </section>

      {activeList.length > 1 && (
        <Panel
          title={`同时使用中的 GPU（${activeList.length}）`}
          subtitle={[
            auth.application.multiServer ?? true
              ? '不同服务器可同时申请与使用'
              : '同一时间只能在一台服务器上持有申请',
            auth.application.multiGpuSameServer
              ? '同一服务器可同时申请多张 GPU'
              : '同一台服务器同一时间只保留一条申请',
          ].join('；')}
        >
          <div className="mygpu-sessions">
            {activeList.map((app) => {
              const gpu = gpuOf(app.serverId, app.gpuIndex);
              return (
                <div key={app.id} className="mygpu-session-row">
                  <span className="dot ok" />
                  <div className="mygpu-session-main">
                    <b>{app.serverName ?? '未关联服务器'} · GPU {app.gpuIndex ?? '—'}</b>
                    <small className="mono">{timeText(app.startAt)} ~ {timeText(app.endAt)}</small>
                  </div>
                  <div className="mygpu-session-live mono">
                    <span title="算力占用">算力 <b>{formatPercent(gpu?.utilization ?? null)}</b></span>
                    <span title="显存占用">
                      显存 <b>{gpu ? `${gpu.memory.used ?? '—'} / ${gpu.memory.total ?? '—'} MiB` : '—'}</b>
                    </span>
                    <span title="温度">
                      温度 <b className={`level-${levelOf(gpu?.temperature ?? 0, 75, 88)}`}>
                        {gpu?.temperature ?? '—'} °C
                      </b>
                    </span>
                  </div>
                  <span className="mono mygpu-session-left">
                    剩余 {countdown(new Date(app.endAt).getTime() - now)}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    {app.serverId !== null && app.serverId !== serverId && (
                      <button className="btn sm" onClick={() => onSwitchServer?.(app.serverId as number)}>
                        切换
                      </button>
                    )}
                    <button className="btn sm danger" onClick={() => setTarget({ app, action: 'release' })}>
                      释放
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      <div className="grid cols-4">
        <Panel title="累计获批时长">
          <Stat value={stats ? `${stats.approvedHours}` : '—'} unit="小时" hint="所有已通过/已释放申请" />
        </Panel>
        <Panel title="近 30 天使用">
          <Stat value={stats ? `${stats.last30Hours}` : '—'} unit="小时" hint="按实际占用区间统计" />
        </Panel>
        <Panel title="申请次数">
          <Stat value={stats?.totalApplications ?? '—'} hint={`获批 ${stats?.approvedCount ?? 0} 次`} />
        </Panel>
        <Panel title="下次可申请">
          <Stat
            small
            value={stats?.nextEligibleAt ? timeText(stats.nextEligibleAt) : '现在可以申请'}
            hint={stats?.pendingCount
              ? `${stats.pendingCount} 条待审核申请`
              : '各服务器独立计算，空闲的服务器可立即申请'}
          />
        </Panel>
      </div>

      <Panel
        title="最近申请记录"
        subtitle="最近 8 条，完整记录请到「GPU 申请」查看"
        flush
        right={<button className="btn sm" onClick={() => { window.location.hash = '#/applications'; }}>查看全部</button>}
      >
        {!data || data.recent.length === 0 ? (
          <Empty>还没有申请记录</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 360 }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>服务器</th>
                  <th>GPU</th>
                  <th>使用时段</th>
                  <th>用途</th>
                  <th>状态</th>
                  <th>申请时间</th>
                  <th>审核时间</th>
                </tr>
              </thead>
              <tbody>
                {data.recent.map((app) => (
                  <tr key={app.id}>
                    <td className="num muted">{app.id}</td>
                    <td>{app.serverName ?? (app.serverId === null
                      ? <span className="muted">未关联</span>
                      : <span className="muted">—</span>)}</td>
                    <td className="num">{app.gpuIndex ?? '—'}</td>
                    <td className="mono muted">
                      {timeText(app.startAt)}<br />{timeText(app.endAt)}
                    </td>
                    <td className="cmd" title={app.purpose}>{truncate(app.purpose, 40)}</td>
                    <td><Chip tone={statusTone(app.status)}>{statusLabel(app.status)}</Chip></td>
                    <td className="mono muted">{timeText(app.createdAt)}</td>
                    <td className="mono muted">{timeText(app.reviewedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {noticeLines.length > 0 && (
        <Panel title="GPU 使用须知" subtitle="申请与释放资源前请确认">
          <ul className="mygpu-notice">
            {noticeLines.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </Panel>
      )}

      <ConfirmDialog
        open={!!target}
        title={target?.action === 'release' ? '释放 GPU 资源' : '撤销申请'}
        description={
          target?.action === 'release'
            ? '释放后剩余时段立即归还，可马上提交新的申请，此操作不可撤销。'
            : '该申请仍在审核中，撤销后立即失效，你可以重新提交新的申请。'
        }
        fields={target ? [
          { label: '申请编号', value: `#${target.app.id}` },
          { label: 'GPU', value: target.app.gpuIndex === null ? '—' : `GPU ${target.app.gpuIndex}` },
          { label: '使用时段', value: `${timeText(target.app.startAt)} ~ ${timeText(target.app.endAt)}` },
          { label: '用途', value: target.app.purpose },
        ] : []}
        confirmText={target?.action === 'release' ? '确认释放' : '确认撤销'}
        busy={busy}
        error={dialogError}
        onCancel={() => !busy && setTarget(null)}
        onConfirm={submitAction}
      />
    </div>
  );
}

function statusLabel(status: string): string {
  return ({
    pending: '待审核',
    approved: '已通过',
    rejected: '已驳回',
    cancelled: '已撤销',
    released: '已释放',
    expired: '已到期',
  } as Record<string, string>)[status] ?? status;
}

function statusTone(status: string): 'ok' | 'warn' | 'crit' | 'info' | '' {
  return ({
    pending: 'warn',
    approved: 'ok',
    rejected: 'crit',
    cancelled: '',
    released: 'info',
    expired: 'info',
  } as Record<string, 'ok' | 'warn' | 'crit' | 'info' | ''>)[status] ?? '';
}