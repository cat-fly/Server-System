import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconGantt, IconRefresh } from '../components/Icons';
import { Chip, Empty, KeyValue, Panel } from '../components/ui';
import { Select } from '../components/Select';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { pref, savePrefs } from '../lib/prefs';
import { formatDuration, truncate } from '../lib/format';
import type { ApplicationTimeline, AuthStatus, GpuApplication, ServerOption } from '../lib/types';

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'crit' | 'info' | '' }> = {
  pending: { label: '待审核', tone: 'warn' },
  approved: { label: '已通过', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'crit' },
  cancelled: { label: '已撤销', tone: '' },
  released: { label: '已释放', tone: 'info' },
  expired: { label: '已到期', tone: 'info' },
};

const USER_COLORS = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#60a5fa', '#fb7185', '#2dd4bf'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DAY_MS = 86400000;

function colorOf(id: number): string {
  return USER_COLORS[Math.abs(id) % USER_COLORS.length];
}

function timeText(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function shortTime(value: string): string {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function overlapSeconds(app: GpuApplication, from: number, to: number): number {
  const start = Math.max(new Date(app.startAt).getTime(), from);
  const end = Math.min(new Date(app.endAt).getTime(), to);
  return Math.max(0, (end - start) / 1000);
}

export default function SchedulePage({
  auth, serverId, server,
}: { auth: AuthStatus; serverId: number | null; server?: ServerOption | null }) {
  const toast = useToast();
  const [days, setDays] = useState<number>(() => pref(auth, 'schedule.days', 14));
  const [gpuFilter, setGpuFilter] = useState<string>('all');
  const [mineOnly, setMineOnly] = useState<boolean>(() => pref(auth, 'schedule.mineOnly', false));
  const [timeline, setTimeline] = useState<ApplicationTimeline | null>(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<GpuApplication | null>(null);
  const lastError = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      setTimeline(await api.timeline(days, serverId));
      lastError.current = null;
    } catch (err) {
      const message = (err as Error).message;
      if (lastError.current !== message) {
        lastError.current = message;
        toast({ tone: 'err', title: '加载 GPU 排期失败', message });
      }
    } finally {
      setLoading(false);
    }
  }, [days, toast, serverId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  // GPU numbering is per server, so a GPU filter would not carry over.
  useEffect(() => {
    setGpuFilter('all');
    setTimeline(null);
  }, [serverId]);

  const geometry = useMemo(() => {
    if (!timeline) return null;
    const from = new Date(timeline.from).getTime();
    const to = new Date(timeline.to).getTime();
    const span = Math.max(1, to - from);
    const ticks: { left: number; label: string; weekday: string; weekend: boolean }[] = [];
    const cursor = new Date(from);
    cursor.setHours(0, 0, 0, 0);
    for (let i = 0; i <= timeline.days + 1; i += 1) {
      const date = new Date(cursor.getTime() + i * DAY_MS);
      const t = date.getTime();
      if (t < from || t >= to) continue;
      ticks.push({
        left: ((t - from) / span) * 100,
        label: `${date.getMonth() + 1}/${date.getDate()}`,
        weekday: WEEKDAYS[date.getDay()],
        weekend: date.getDay() === 0 || date.getDay() === 6,
      });
    }
    const step = timeline.days <= 14 ? 1 : timeline.days <= 30 ? 2 : 5;
    const now = Date.now();
    const startDay = new Date(from).getDay();
    return {
      from,
      to,
      span,
      ticks,
      step,
      lead: {
        width: ticks.length ? ticks[0].left : 100,
        weekend: startDay === 0 || startDay === 6,
      },
      nowLeft: now >= from && now <= to ? ((now - from) / span) * 100 : null,
    };
  }, [timeline]);

  const rows = useMemo(() => {
    const list = timeline?.gpus ?? [];
    const indexes = new Set<number>();
    list.forEach((g) => indexes.add(g.index));
    (timeline?.applications ?? []).forEach((a) => {
      if (a.gpuIndex !== null) indexes.add(a.gpuIndex);
    });
    const built = Array.from(indexes).sort((a, b) => a - b).map((index) => ({
      key: String(index),
      label: `GPU ${index}`,
      hint: list.find((g) => g.index === index)?.name ?? '',
      gpuIndex: index as number | null,
    }));
    if ((timeline?.applications ?? []).some((a) => a.gpuIndex === null)) {
      built.push({ key: 'any', label: '任意 GPU（历史）', hint: '未指定具体显卡', gpuIndex: null });
    }
    return built;
  }, [timeline]);

  const filteredApps = useMemo(() => {
    let apps = timeline?.applications ?? [];
    if (mineOnly) apps = apps.filter((a) => a.userId === auth.user?.id);
    if (gpuFilter !== 'all') {
      const index = Number(gpuFilter);
      apps = apps.filter((a) => a.gpuIndex === index);
    }
    return apps;
  }, [timeline, mineOnly, gpuFilter, auth.user?.id]);

  const visibleRows = gpuFilter === 'all'
    ? rows
    : rows.filter((row) => row.gpuIndex === Number(gpuFilter));

  const now = Date.now();

  const rowInfos = useMemo(() => {
    if (!geometry) return [];
    return visibleRows.map((row) => {
      // Current status always looks at approved applications of the real GPU,
      // regardless of the "mine only" filter.
      const allApps = (timeline?.applications ?? []).filter((app) =>
        row.gpuIndex === null ? app.gpuIndex === null : app.gpuIndex === row.gpuIndex);
      const apps = filteredApps.filter((app) =>
        row.gpuIndex === null ? app.gpuIndex === null : app.gpuIndex === row.gpuIndex);
      const approved = apps.filter((a) => a.status === 'approved');
      const occupied = approved.reduce(
        (sum, app) => sum + overlapSeconds(app, geometry.from, geometry.to), 0);
      const freePercent = Math.max(0, 100 - (occupied * 1000 / geometry.span) * 100);
      const live = allApps
        .filter((a) => a.status === 'approved')
        .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
      const activeApp = live.find((a) =>
        new Date(a.startAt).getTime() <= now && new Date(a.endAt).getTime() > now) ?? null;
      const upcomingApp = activeApp ? null : live.find((a) => new Date(a.startAt).getTime() > now) ?? null;
      const soon = !!upcomingApp
        && new Date(upcomingApp.startAt).getTime() - now < 24 * 3600 * 1000;
      const state: 'active' | 'soon' | 'free' = activeApp ? 'active' : soon ? 'soon' : 'free';
      return {
        row, apps, approvedCount: approved.length, freePercent, occupiedSeconds: occupied,
        state, activeApp, upcomingApp,
      };
    });
  }, [geometry, visibleRows, filteredApps, rows, timeline, now]);

  // 排期一览：使用中优先，其次即将开始的已通过申请，最后待审核，均按开始时间排序。
  const agenda = useMemo(() => {
    const startMs = (a: GpuApplication) => new Date(a.startAt).getTime();
    const rank = (a: GpuApplication) => {
      if (a.status === 'approved' && startMs(a) <= now
        && new Date(a.endAt).getTime() > now) return 0;
      if (a.status === 'approved') return 1;
      return 2;
    };
    return filteredApps
      .slice()
      .sort((a, b) => rank(a) - rank(b) || startMs(a) - startMs(b))
      .slice(0, 15);
  }, [filteredApps, now]);

  const approvedCount = filteredApps.filter((a) => a.status === 'approved').length;
  const pendingCount = filteredApps.filter((a) => a.status === 'pending').length;
  const mineCount = filteredApps.filter((a) => a.userId === auth.user?.id).length;
  const activeCount = rowInfos.filter((info) => info.state === 'active').length;
  const avgFree = rowInfos.length
    ? rowInfos.reduce((sum, info) => sum + info.freePercent, 0) / rowInfos.length
    : 100;

  return (
    <div className="col schedule-page" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>GPU 排期</h1>
          <p>
            {server ? `${server.name}${server.isLocal ? '（本机）' : `（${server.ip}）`} · ` : ''}
            各显卡占用时间轴，点击色块查看详情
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
        <div className="seg">
          {[7, 14, 30, 60].map((d) => (
            <button key={d} className={days === d ? 'active' : ''}
              onClick={() => { setDays(d); savePrefs({ 'schedule.days': d }); }}>
              {d} 天
            </button>
          ))}
        </div>
        {(timeline?.gpus?.length ?? 0) > 6 ? (
          <Select
            size="sm"
            value={gpuFilter}
            ariaLabel="按显卡筛选"
            title="按显卡筛选"
            options={[
              { value: 'all', label: '全部显卡' },
              ...(timeline?.gpus ?? []).map((g) => ({
                value: String(g.index),
                label: `GPU ${g.index}`,
                hint: g.name ?? '',
              })),
            ]}
            onChange={setGpuFilter}
          />
        ) : (
          <div className="seg">
            <button className={gpuFilter === 'all' ? 'active' : ''} onClick={() => setGpuFilter('all')}>
              全部显卡
            </button>
            {(timeline?.gpus ?? []).map((g) => (
              <button key={g.index} className={gpuFilter === String(g.index) ? 'active' : ''}
                onClick={() => setGpuFilter(String(g.index))}>
                GPU {g.index}
              </button>
            ))}
          </div>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={mineOnly}
            onChange={(e) => { setMineOnly(e.target.checked); savePrefs({ 'schedule.mineOnly': e.target.checked }); }}
          />
          仅看我的
        </label>
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
      </div>

      <div className="schedule-metrics">
        <div className="schedule-metric">
          <span>显卡</span>
          <b>{visibleRows.length}<small>张</small></b>
        </div>
        <div className="schedule-metric">
          <span>使用中</span>
          <b className={activeCount > 0 ? 'level-warn' : 'level-ok'}>
            {activeCount}<small>张</small>
          </b>
        </div>
        <div className="schedule-metric">
          <span>已通过</span>
          <b className="level-ok">{approvedCount}<small>条</small></b>
        </div>
        <div className="schedule-metric">
          <span>待审核</span>
          <b className="level-warn">{pendingCount}<small>条</small></b>
        </div>
        <div className="schedule-metric">
          <span>我的申请</span>
          <b>{mineCount}<small>条</small></b>
        </div>
        <div className="schedule-metric">
          <span>平均可用率</span>
          <b>{avgFree.toFixed(0)}<small>%</small></b>
          <div className="schedule-meter"><i style={{ width: `${Math.min(100, Math.max(0, avgFree))}%` }} /></div>
        </div>
      </div>

      <Panel
        className="schedule-panel"
        title="占用时间轴"
        subtitle={loading
          ? '加载中…'
          : `${visibleRows.length} 张显卡 · 使用中 ${activeCount} 张 · ${filteredApps.length} 条占用`}
        right={
          <div className="timeline-legend">
            <span><i style={{ background: '#34d399' }} />已通过</span>
            <span><i className="pending" />待审核</span>
            <span><i style={{ background: '#38bdf8' }} />我的申请</span>
            <span><i className="now" />当前时间</span>
          </div>
        }
      >
        {!timeline || !geometry ? (
          <Empty>正在加载排期…</Empty>
        ) : visibleRows.length === 0 ? (
          <Empty>当前筛选条件下没有 GPU 排期</Empty>
        ) : (
          <div className="schedule-board">
            <div className="schedule-scroll">
              <div className="schedule-grid">
                <div className="schedule-head">
                  <div className="schedule-gpu-col">
                    <span className="schedule-head-title">显卡 / 可用率</span>
                  </div>
                  <div className="schedule-track">
                    {geometry.ticks.map((tick, index) => (
                      index % geometry.step === 0 && (
                        <span
                          key={tick.left}
                          className="schedule-tick"
                          style={{
                            left: `${tick.left}%`,
                            transform: tick.left < 1
                              ? 'none'
                              : tick.left > 99 ? 'translateX(-100%)' : undefined,
                          }}
                        >
                          <b>{tick.label}</b>
                          <small>{tick.weekday}</small>
                        </span>
                      )
                    ))}
                    {geometry.nowLeft !== null && (
                      <span
                        className="schedule-now-label"
                        style={{
                          left: geometry.nowLeft < 2.5 ? '2px' : `${geometry.nowLeft}%`,
                          transform: geometry.nowLeft < 2.5
                            ? 'none'
                            : geometry.nowLeft > 97.5 ? 'translateX(-100%)' : undefined,
                        }}
                      >
                        现在
                      </span>
                    )}
                  </div>
                </div>

                {rowInfos.map(({
                  row, apps, approvedCount: rowApproved, freePercent, state, activeApp, upcomingApp,
                }) => (
                  <div key={row.key} className={`schedule-row ${state === 'active' ? 'is-active' : ''}`}>
                    <div className="schedule-gpu-col">
                      <div className="schedule-gpu-title">
                        <span className="schedule-gpu-badge">{row.label}</span>
                        <b title={row.hint}>{truncate(row.hint || '未命名显卡', 26)}</b>
                      </div>
                      <div className="schedule-gpu-status">
                        <span className={`schedule-state ${state}`}>
                          <i />
                          {state === 'active' ? '使用中' : state === 'soon' ? '即将开始' : '空闲'}
                        </span>
                        <span className="schedule-state-detail">
                          {state === 'active' && activeApp
                            ? `${activeApp.userId === auth.user?.id ? '我' : activeApp.userName ?? activeApp.userAccount} · 至 ${shortTime(activeApp.endAt)}`
                            : state === 'soon' && upcomingApp
                              ? `${shortTime(upcomingApp.startAt)} 开始`
                              : `可用 ${freePercent.toFixed(0)}%`}
                        </span>
                      </div>
                      <div className="schedule-gpu-meta">
                        <span>{rowApproved} 条已通过</span>
                        <span>· 空闲 {freePercent.toFixed(0)}%</span>
                      </div>
                    </div>
                    <div className="schedule-track">
                      {geometry.lead.width > 0 && (
                        <span
                          className={`schedule-day ${geometry.lead.weekend ? 'weekend' : ''}`}
                          style={{ left: 0, width: `${geometry.lead.width}%` }}
                        />
                      )}
                      {geometry.ticks.map((tick, index) => {
                        const nextLeft = geometry.ticks[index + 1]?.left ?? 100;
                        const width = Math.max(0, nextLeft - tick.left);
                        return (
                          <span
                            key={tick.left}
                            className={`schedule-day ${tick.weekend ? 'weekend' : ''}`}
                            style={{ left: `${tick.left}%`, width: `${width}%` }}
                          />
                        );
                      })}
                      {geometry.nowLeft !== null && geometry.nowLeft > 0.2 && (
                        <span className="schedule-past" style={{ width: `${geometry.nowLeft}%` }} />
                      )}
                      {geometry.nowLeft !== null && (
                        <span className="schedule-now" style={{ left: `${geometry.nowLeft}%` }} />
                      )}
                      {apps.length === 0 && (
                        <span className="schedule-free">全时段空闲</span>
                      )}
                      {apps.map((app) => {
                        const start = new Date(app.startAt).getTime();
                        const end = new Date(app.endAt).getTime();
                        const left = Math.min(100, Math.max(0, ((start - geometry.from) / geometry.span) * 100));
                        const width = Math.min(
                          100 - left,
                          Math.max(0.7, ((Math.min(end, geometry.to) - Math.max(start, geometry.from)) / geometry.span) * 100),
                        );
                        const mine = app.userId === auth.user?.id;
                        const activeNow = app.status === 'approved' && start <= now && end > now;
                        return (
                          <button
                            key={app.id}
                            type="button"
                            className={`schedule-bar ${app.status} ${mine ? 'mine' : ''} ${activeNow ? 'active' : ''} ${width < 6 ? 'narrow' : ''}`}
                            style={{
                              left: `${left}%`,
                              width: `${width}%`,
                              ['--bar-color' as string]: colorOf(app.userId),
                            }}
                            title={`${app.userName ?? app.userAccount} · ${timeText(app.startAt)} ~ ${timeText(app.endAt)} · ${STATUS[app.status]?.label ?? app.status}${activeNow ? '（使用中）' : ''}`}
                            onClick={() => setDetail(app)}
                          >
                            <b>{mine ? '我' : app.userName ?? app.userAccount}</b>
                            <small>
                              {activeNow
                                ? `使用中 · 至 ${shortTime(app.endAt)}`
                                : `${shortTime(app.startAt)} – ${shortTime(app.endAt)}`}
                            </small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        className="schedule-extra"
        title="排期一览"
        subtitle="使用中 / 即将开始 / 待审核，按时间排序（跟随当前筛选）"
      >
        {agenda.length === 0 ? (
          <Empty>当前筛选下窗口内没有排期记录</Empty>
        ) : (
          <div className="schedule-agenda">
            <div className="schedule-agenda-head">
              <span>状态</span>
              <span>GPU</span>
              <span>申请人</span>
              <span>使用时段</span>
              <span>时长</span>
              <span>剩余 / 距开始</span>
              <span>审核</span>
              <span>用途</span>
            </div>
            {agenda.map((app) => {
              const start = new Date(app.startAt).getTime();
              const end = new Date(app.endAt).getTime();
              const active = app.status === 'approved' && start <= now && end > now;
              const upcoming = app.status === 'approved' && start > now;
              const mine = app.userId === auth.user?.id;
              return (
                <div
                  className={`schedule-agenda-row ${active ? 'is-active' : ''}`}
                  key={app.id}
                  onClick={() => setDetail(app)}
                >
                  <span>
                    <Chip tone={active ? 'ok' : upcoming ? 'info' : STATUS[app.status]?.tone ?? ''}>
                      {active ? '使用中' : upcoming ? '即将开始' : STATUS[app.status]?.label ?? app.status}
                    </Chip>
                  </span>
                  <span className="schedule-gpu-badge">
                    {app.gpuIndex === null ? '任意' : `GPU ${app.gpuIndex}`}
                  </span>
                  <span className={mine ? 'level-ok' : ''}>{mine ? '我' : app.userName ?? app.userAccount}</span>
                  <span className="mono muted">{shortTime(app.startAt)} – {shortTime(app.endAt)}</span>
                  <span className="mono muted">
                    {formatDuration((end - start) / 1000)}
                  </span>
                  <span className="mono">
                    {active
                      ? `剩余 ${formatDuration((end - now) / 1000)}`
                      : upcoming
                        ? `${formatDuration((start - now) / 1000)} 后开始`
                        : '—'}
                  </span>
                  <span className="schedule-agenda-review" title={app.reviewComment ?? ''}>
                    {app.status === 'pending'
                      ? '待审核'
                      : app.reviewerName ?? (app.reviewedAt ? '系统自动审核' : '—')}
                  </span>
                  <span className="schedule-agenda-purpose" title={app.purpose}>
                    {app.purpose || '—'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {detail && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDetail(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="申请详情">
            <div className="modal-head">
              <div className="modal-icon"><IconGantt size={18} /></div>
              <div>
                <h2>申请详情 #{detail.id}</h2>
                <p>{STATUS[detail.status]?.label ?? detail.status}</p>
              </div>
            </div>
            <div className="modal-body">
              <KeyValue items={[
                ['申请人', `${detail.userName ?? ''} (${detail.userAccount ?? ''})`],
                ['GPU', detail.gpuIndex === null ? '任意 GPU（历史）' : `GPU ${detail.gpuIndex}`],
                ['使用时段', `${timeText(detail.startAt)} ~ ${timeText(detail.endAt)}`],
                ['时长', formatDuration((new Date(detail.endAt).getTime() - new Date(detail.startAt).getTime()) / 1000)],
                ['用途', detail.purpose],
                ['申请时间', timeText(detail.createdAt)],
                ['审核时间', timeText(detail.reviewedAt)],
                ['审核人', detail.reviewerName ?? '—'],
                ['审核意见', detail.reviewComment ?? '—'],
              ]} />
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setDetail(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}