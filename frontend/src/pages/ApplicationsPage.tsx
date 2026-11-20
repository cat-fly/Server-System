import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  IconAlert, IconCalendar, IconCheck, IconClose, IconGantt, IconPlus, IconRefresh,
} from '../components/Icons';
import { Chip, Empty, KeyValue, Panel } from '../components/ui';
import { Select } from '../components/Select';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { can } from '../lib/access';
import { formatDuration, truncate } from '../lib/format';
import type {
  ApplicationTimeline, AuthStatus, Eligibility, FreeSlot, GpuApplication, ServerOption,
} from '../lib/types';

type Tab = 'mine' | 'pending' | 'all';

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'crit' | 'info' | '' }> = {
  pending: { label: '待审核', tone: 'warn' },
  approved: { label: '已通过', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'crit' },
  cancelled: { label: '已撤销', tone: '' },
  released: { label: '已释放', tone: 'info' },
  expired: { label: '已到期', tone: 'info' },
};

type Action = 'approve' | 'reject' | 'withdraw' | 'release';

const ACTION_META: Record<Action, { title: string; description: string; confirm: string }> = {
  approve: {
    title: '通过 GPU 申请',
    description: '通过前会再次校验时间冲突。',
    confirm: '确认通过',
  },
  reject: {
    title: '驳回 GPU 申请',
    description: '驳回后申请人需要重新提交申请。',
    confirm: '确认驳回',
  },
  withdraw: {
    title: '撤销申请',
    description: '该申请仍在审核中，撤销后立即失效，你可以重新提交新的申请。',
    confirm: '确认撤销',
  },
  release: {
    title: '释放 GPU 资源',
    description: '释放后剩余使用时段立即归还，可马上提交新的申请，此操作不可撤销。',
    confirm: '确认释放',
  },
};

const USER_COLORS = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#60a5fa', '#fb7185', '#2dd4bf'];

function colorOf(id: number): string {
  return USER_COLORS[Math.abs(id) % USER_COLORS.length];
}

function toDateInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function combine(date: string, time: string): Date {
  return new Date(`${date}T${time || '00:00'}:00`);
}

function text(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function slotTime(value: string): string {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function rangeLabel(date: string, time: string): string {
  if (!date) return '—';
  const value = new Date(`${date}T${time || '00:00'}:00`);
  if (Number.isNaN(value.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}/${pad(value.getMonth() + 1)}/${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/** Overlap of several GPUs' free windows, so one window fits every selected card. */
function intersectSlots(lists: FreeSlot[][]): FreeSlot[] {
  if (!lists.length) return [];
  const toRange = (slot: FreeSlot) => ({
    start: new Date(slot.startAt).getTime(),
    end: new Date(slot.endAt).getTime(),
  });
  let current = lists[0].map(toRange);
  for (let i = 1; i < lists.length; i += 1) {
    const next = lists[i].map(toRange);
    const merged: { start: number; end: number }[] = [];
    current.forEach((a) => {
      next.forEach((b) => {
        const start = Math.max(a.start, b.start);
        const end = Math.min(a.end, b.end);
        if (end > start) merged.push({ start, end });
      });
    });
    current = merged.sort((a, b) => a.start - b.start);
    if (!current.length) break;
  }
  return current.map((range) => ({
    startAt: new Date(range.start).toISOString(),
    endAt: new Date(range.end).toISOString(),
  }));
}

function spanText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes >= 1440) {
    const days = minutes / 1440;
    return `${Number.isInteger(days) ? days : days.toFixed(1)} 天`;
  }
  if (minutes >= 60) {
    const hours = minutes / 60;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
  }
  return `${minutes} 分钟`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function overlapSeconds(app: GpuApplication, from: number, to: number): number {
  const start = Math.max(new Date(app.startAt).getTime(), from);
  const end = Math.min(new Date(app.endAt).getTime(), to);
  return Math.max(0, (end - start) / 1000);
}

function barGeometry(app: GpuApplication, from: number, to: number) {
  const start = new Date(app.startAt).getTime();
  const end = new Date(app.endAt).getTime();
  const span = Math.max(1, to - from);
  const left = Math.min(100, Math.max(0, ((start - from) / span) * 100));
  const width = Math.min(100 - left, Math.max(0.7, ((Math.min(end, to) - Math.max(start, from)) / span) * 100));
  return { left, width };
}

export default function ApplicationsPage({
  auth, serverId, server,
}: {
  auth: AuthStatus;
  serverId: number | null;
  server?: ServerOption | null;
}) {
  const toast = useToast();
  const canManage = can(auth, 'application.review');
  const canApply = can(auth, 'application.create');
  const canViewAll = can(auth, 'application.view.all');

  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [timeline, setTimeline] = useState<ApplicationTimeline | null>(null);
  const [rows, setRows] = useState<Record<Tab, GpuApplication[]>>({ mine: [], pending: [], all: [] });
  const [meta, setMeta] = useState<Record<Tab, { total: number; pages: number }>>({
    mine: { total: 0, pages: 1 },
    pending: { total: 0, pages: 1 },
    all: { total: 0, pages: 1 },
  });
  const [pageByTab, setPageByTab] = useState<Record<Tab, number>>({ mine: 1, pending: 1, all: 1 });
  const [pageSize, setPageSize] = useState(auth.application.pageSize || 10);
  const [tab, setTab] = useState<Tab>(
    can(auth, 'application.create') || can(auth, 'application.view.all') ? 'mine' : 'pending',
  );
  const [days, setDays] = useState(14);
  const [loading, setLoading] = useState(true);

  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeAgreed, setNoticeAgreed] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  // Several GPUs on the same server can be requested in one go.
  const [gpuSelection, setGpuSelection] = useState<string[]>([]);
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('00:00');
  const [endDate, setEndDate] = useState('');
  const [endTime, setEndTime] = useState('00:00');
  const [purpose, setPurpose] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slots, setSlots] = useState<FreeSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [pickedSlot, setPickedSlot] = useState<string | null>(null);

  const [timelineDetail, setTimelineDetail] = useState<GpuApplication | null>(null);
  const [target, setTarget] = useState<GpuApplication | null>(null);
  const [action, setAction] = useState<Action>('withdraw');
  const [comment, setComment] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastError = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      const [nextEligibility, nextTimeline] = await Promise.all([
        canApply ? api.eligibility(serverId) : Promise.resolve(null),
        api.timeline(days, serverId),
      ]);
      lastError.current = null;
      setEligibility(nextEligibility);
      setTimeline(nextTimeline);

      const emptyPage = {
        applications: [] as GpuApplication[],
        total: 0,
        page: 1,
        pages: 1,
        pageSize,
      };
      const [mine, pending, all] = await Promise.all([
        canApply || canViewAll
          ? api.applications('mine', pageByTab.mine, pageSize)
          : Promise.resolve(emptyPage),
        canManage
          ? api.applications('pending', pageByTab.pending, pageSize)
          : Promise.resolve(emptyPage),
        canViewAll
          ? api.applications('all', pageByTab.all, pageSize)
          : Promise.resolve(emptyPage),
      ]);
      setRows({ mine: mine.applications, pending: pending.applications, all: all.applications });
      setMeta({
        mine: { total: mine.total, pages: mine.pages },
        pending: { total: pending.total, pages: pending.pages },
        all: { total: all.total, pages: all.pages },
      });
      setPageByTab((prev) => {
        const next = { mine: mine.page, pending: pending.page, all: all.page };
        return next.mine === prev.mine && next.pending === prev.pending && next.all === prev.all
          ? prev
          : next;
      });
    } catch (err) {
      const message = (err as Error).message;
      if (lastError.current !== message) {
        lastError.current = message;
        toast({ tone: 'err', title: '加载 GPU 申请失败', message });
      }
    } finally {
      setLoading(false);
    }
  }, [canApply, canManage, canViewAll, days, pageByTab, pageSize, toast, serverId]);

  // Switching machines invalidates the per-server eligibility, timeline and form.
  useEffect(() => {
    setEligibility(null);
    setTimeline(null);
    setFormOpen(false);
    setSlots([]);
    setPickedSlot(null);
  }, [serverId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  const maxDays = eligibility?.maxDays ?? auth.application.maxDays;
  const autoApprove = eligibility?.autoApprove ?? auth.application.autoApprove ?? false;
  const notice = (eligibility?.notice ?? auth.application.notice ?? '').trim();
  // Admin-configurable concurrency limits.
  const multiServer = eligibility?.allowMultiServer ?? auth.application.multiServer ?? true;
  const multiGpu = eligibility?.allowMultiGpuSameServer
    ?? auth.application.multiGpuSameServer ?? false;
  const quickDurations = useMemo(() => {
    const presets = [
      { label: '1 小时', hours: 1 },
      { label: '4 小时', hours: 4 },
      { label: '12 小时', hours: 12 },
      { label: '1 天', hours: 24 },
    ];
    if (maxDays > 1) {
      presets.push({ label: `${maxDays} 天`, hours: maxDays * 24 });
    }
    return presets;
  }, [maxDays]);

  const slotDays = Math.min(30, Math.max(maxDays, 7));
  const gpuOptions = eligibility?.gpus ?? timeline?.gpus ?? [];
  const gpuSelectionKey = gpuSelection.join(',');
  const gpuIndex = gpuSelection[0] ?? '';
  // Cards already requested by this user: one active request per GPU.
  const busyGpuMap = useMemo(() => {
    const map = new Map<number, string>();
    (eligibility?.busyGpus ?? []).forEach((item) => map.set(item.index, item.until));
    return map;
  }, [eligibility]);

  const toggleGpu = (value: string) => {
    if (busyGpuMap.has(Number(value))) return;
    setPickedSlot(null);
    setGpuSelection((prev) => {
      const next = prev.includes(value)
        ? prev.filter((item) => item !== value)
        : [...prev, value];
      return next.sort((a, b) => Number(a) - Number(b));
    });
  };

  // Free windows shared by every selected GPU, so one window fits them all.
  useEffect(() => {
    if (!formOpen || gpuSelection.length === 0) {
      setSlots([]);
      setSlotsError(null);
      return;
    }
    let alive = true;
    setSlotsLoading(true);
    setSlotsError(null);
    Promise.all(gpuSelection.map((index) => api.freeSlots(Number(index), slotDays, serverId)))
      .then((results) => {
        if (alive) setSlots(intersectSlots(results.map((res) => res.slots)));
      })
      .catch((err) => {
        if (!alive) return;
        setSlots([]);
        setSlotsError((err as Error).message);
      })
      .finally(() => { if (alive) setSlotsLoading(false); });
    return () => { alive = false; };
    // gpuSelectionKey covers the array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, gpuSelectionKey, slotDays, serverId]);

  const startApply = () => {
    if (notice) {
      setNoticeAgreed(false);
      setNoticeOpen(true);
      return;
    }
    openForm();
  };

  const openForm = () => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    const end = new Date(start.getTime() + Math.min(maxDays, 1) * 86400000);
    setStartDate(toDateInput(start));
    setStartTime(toTimeInput(start));
    setEndDate(toDateInput(end));
    setEndTime(toTimeInput(end));
    const gpus = eligibility?.gpus ?? timeline?.gpus ?? [];
    const free = gpus.find((gpu) => !busyGpuMap.has(gpu.index)) ?? gpus[0];
    setGpuSelection(free ? [String(free.index)] : []);
    setPurpose('');
    setFormError(null);
    setPickedSlot(null);
    setFormOpen(true);
  };

  const durationDays = useMemo(() => {
    if (!startDate || !endDate) return null;
    const start = combine(startDate, startTime);
    const end = combine(endDate, endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return (end.getTime() - start.getTime()) / 86400000;
  }, [startDate, startTime, endDate, endTime]);

  const applyPreset = (hours: number) => {
    const start = combine(startDate, startTime);
    if (Number.isNaN(start.getTime())) return;
    const end = new Date(start.getTime() + hours * 3600000);
    setEndDate(toDateInput(end));
    setEndTime(toTimeInput(end));
  };

  const pickSlot = (slot: FreeSlot) => {
    const start = new Date(slot.startAt);
    const slotEnd = new Date(slot.endAt);
    if (Number.isNaN(start.getTime()) || Number.isNaN(slotEnd.getTime())) return;
    const preferred = durationDays && durationDays > 0 ? durationDays * 86400000 : 86400000;
    const span = Math.min(preferred, maxDays * 86400000, slotEnd.getTime() - start.getTime());
    const end = new Date(start.getTime() + Math.max(900000, span));
    setStartDate(toDateInput(start));
    setStartTime(toTimeInput(start));
    setEndDate(toDateInput(end));
    setEndTime(toTimeInput(end));
    setPickedSlot(slot.startAt);
    setFormError(null);
  };

  const submit = async () => {
    setFormError(null);
    if (gpuSelection.length === 0) {
      setFormError('请选择具体要使用的 GPU');
      return;
    }
    if (!startDate || !endDate) {
      setFormError('请通过日期选择器设置开始与结束日期');
      return;
    }
    const start = combine(startDate, startTime);
    const end = combine(endDate, endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      setFormError('日期或时间格式不正确');
      return;
    }
    if (end <= start) {
      setFormError('结束时间必须晚于开始时间');
      return;
    }
    const span = (end.getTime() - start.getTime()) / 86400000;
    if (span > maxDays) {
      setFormError(`单次申请最长 ${maxDays} 天，当前为 ${span.toFixed(1)} 天`);
      return;
    }
    if (start.getTime() < Date.now() - 60000) {
      setFormError('开始时间不能早于当前时间');
      return;
    }
    if (purpose.trim().length < 3) {
      setFormError('请填写申请用途（至少 3 个字符）');
      return;
    }

    setSubmitting(true);
    const done: number[] = [];
    let allApproved = true;
    const failures: string[] = [];
    // One application per GPU: each one keeps its own review/release lifecycle.
    for (const index of gpuSelection) {
      try {
        const created = await api.createApplication({
          serverId: serverId as number,
          gpuIndex: Number(index),
          startAt: start.toISOString(),
          endAt: end.toISOString(),
          purpose: purpose.trim(),
        });
        done.push(Number(index));
        if (created.status !== 'approved') allApproved = false;
      } catch (err) {
        failures.push(`GPU ${index}：${(err as Error).message}`);
      }
    }
    setSubmitting(false);

    if (done.length === 0) {
      setFormError(failures.join('；'));
      return;
    }

    if (failures.length > 0) {
      toast({
        tone: 'err',
        title: `已提交 ${done.length} 条，${failures.length} 条失败`,
        message: failures.join('；'),
      });
    } else if (done.length === 1) {
      toast(allApproved
        ? { tone: 'ok', title: '申请已自动通过', message: '自动审核已通过，可在「我的 GPU」查看使用倒计时' }
        : { tone: 'ok', title: '申请已提交', message: '等待管理员审核，可在「我的申请」中查看进度' });
    } else {
      toast({
        tone: 'ok',
        title: `已提交 ${done.length} 条申请`,
        message: `GPU ${done.join('、')} · ${allApproved ? '已自动审核通过' : '等待管理员审核'}`,
      });
    }
    setFormOpen(false);
    await load();
  };

  const openAction = (app: GpuApplication, next: Action) => {
    setTarget(app);
    setAction(next);
    setComment('');
    setDialogError(null);
  };

  const submitAction = async () => {
    if (!target) return;
    setBusy(true);
    setDialogError(null);
    try {
      if (action === 'withdraw') {
        await api.withdrawApplication(target.id);
        toast({ tone: 'ok', title: `申请 #${target.id} 已撤销`, message: '待审核申请已撤回，可重新提交' });
      } else if (action === 'release') {
        await api.releaseApplication(target.id);
        toast({ tone: 'ok', title: `申请 #${target.id} 已释放`, message: '资源已提前释放，可立即提交新的申请' });
      } else {
        await api.reviewApplication(target.id, action, comment.trim());
        toast({
          tone: 'ok',
          title: action === 'approve' ? `申请 #${target.id} 已通过` : `申请 #${target.id} 已驳回`,
        });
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

  const timelineRows = useMemo(() => {
    const list = timeline?.gpus ?? [];
    const indexes = new Set<number>();
    list.forEach((g) => indexes.add(g.index));
    (timeline?.applications ?? []).forEach((a) => {
      if (a.gpuIndex !== null) indexes.add(a.gpuIndex);
    });
    const rows = Array.from(indexes).sort((a, b) => a - b).map((index) => ({
      key: String(index),
      label: `GPU ${index}`,
      hint: list.find((g) => g.index === index)?.name ?? '',
      gpuIndex: index as number | null,
    }));
    // Legacy rows only: new applications always target a concrete GPU.
    if ((timeline?.applications ?? []).some((a) => a.gpuIndex === null)) {
      rows.push({ key: 'any', label: '任意 GPU（历史）', hint: '未指定具体显卡', gpuIndex: null });
    }
    return rows;
  }, [timeline]);

  const geometry = useMemo(() => {
    if (!timeline) return null;
    const from = new Date(timeline.from).getTime();
    const to = new Date(timeline.to).getTime();
    const span = Math.max(1, to - from);
    const ticks: { left: number; label: string; weekday: string; weekend: boolean }[] = [];
    const cursor = new Date(from);
    cursor.setHours(0, 0, 0, 0);
    for (let i = 0; i <= timeline.days + 1; i += 1) {
      const date = new Date(cursor.getTime() + i * 86400000);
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
      from, to, span, ticks, step,
      lead: {
        width: ticks.length ? ticks[0].left : 100,
        weekend: startDay === 0 || startDay === 6,
      },
      nowLeft: now >= from && now <= to ? ((now - from) / span) * 100 : null,
    };
  }, [timeline]);

  const nowMs = Date.now();

  const visible = rows[tab];
  const tabs: { id: Tab; label: string; count: number; show: boolean }[] = [
    { id: 'mine', label: '我的申请', count: meta.mine.total, show: canApply || canViewAll },
    { id: 'pending', label: '待审核', count: meta.pending.total, show: canManage },
    { id: 'all', label: '全部申请', count: meta.all.total, show: canViewAll },
  ];
  const currentPage = pageByTab[tab];
  const pageCount = Math.max(1, meta[tab].pages);
  const sizeOptions = Array.from(new Set([pageSize, 10, 20, 50, 100])).sort((a, b) => a - b);

  const changePage = (next: number) => {
    setPageByTab((prev) => ({ ...prev, [tab]: Math.min(Math.max(1, next), pageCount) }));
  };

  const changePageSize = (size: number) => {
    setPageSize(size);
    setPageByTab({ mine: 1, pending: 1, all: 1 });
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>GPU 使用申请</h1>
          <p>
            {server
              ? `当前服务器：${server.name}${server.isLocal ? '（本机）' : `（${server.ip}）`}。`
              : ''}
            单次最长 {maxDays} 天；{multiGpu ? '同一张显卡同一时间只能有一条有效申请' : '申请时间不可重叠'}。
            {multiServer ? '不同服务器可同时申请与使用' : '同一时间只能在一台服务器上持有申请'}
            {multiGpu ? '，同一服务器可同时申请多张 GPU。' : '，每台服务器同一时间仅保留一条申请。'}
            排期见「GPU 排期」，当前使用与倒计时见「我的 GPU」。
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
          {[7, 14, 30].map((d) => (
            <button key={d} className={days === d ? 'active' : ''} onClick={() => setDays(d)}>
              {d} 天
            </button>
          ))}
        </div>
        <button className="btn" onClick={load}>
          <IconRefresh /> 刷新
        </button>
        {canApply && (
          <button
            className="btn primary"
            disabled={!eligibility?.canApply}
            title={eligibility?.canApply ? '提交新的 GPU 申请' : eligibility?.reason ?? '当前无法申请'}
            onClick={startApply}
          >
            <IconPlus /> 申请使用 GPU
          </button>
        )}
      </div>

      {canApply && eligibility && (
        <section className={`apply-hero ${eligibility.canApply ? 'ready' : 'waiting'}`}>
          <div className="apply-hero-icon">
            {eligibility.canApply ? <IconCheck size={20} /> : <IconAlert size={20} />}
          </div>
          <div className="apply-hero-main">
            <b>
              {!eligibility.enabled
                ? 'GPU 申请已关闭'
                : eligibility.canApply
                  ? '现在可以申请 GPU'
                  : eligibility.reason ?? '当前无法申请'}
            </b>
            <p>
              {eligibility.canApply
                ? (autoApprove
                  ? `单次最长 ${eligibility.maxDays} 天，提交后由系统自动审核通过，可立即在「我的 GPU」查看倒计时。`
                  : `单次最长 ${eligibility.maxDays} 天，提交后等待管理员审核；审核通过后可在「我的 GPU」查看倒计时。`)
                : eligibility.nextEligibleAt
                  ? `该服务器可再次申请时间：${text(eligibility.nextEligibleAt)}${
                    multiServer ? '（其他服务器不受影响）' : ''}`
                  : multiServer
                    ? '请等待当前服务器上的申请审核或结束后再提交；其他服务器仍可申请。'
                    : '请等待当前申请审核或结束后再提交。'}
            </p>
          </div>
          <div className="apply-hero-stats">
            <div><span>单次上限</span><b>{eligibility.maxDays} 天</b></div>
            <div><span>待审核</span><b>{eligibility.pending.length}</b></div>
            <div><span>可选显卡</span><b>{eligibility.gpus.length}</b></div>
            <div>
              <span>审核方式</span>
              <b className={autoApprove ? 'level-ok' : ''}>{autoApprove ? '自动' : '人工'}</b>
            </div>
          </div>
        </section>
      )}

      <Panel
        className="schedule-panel compact-panel"
        title="GPU 占用时间轴"
        subtitle={timeline ? `${timeline.days} 天内已通过 / 待审核的申请 · 点击色块查看详情` : '加载中…'}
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
          <Empty>正在加载时间轴…</Empty>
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

                {timelineRows.map((row) => {
                  const apps = timeline.applications.filter((app) =>
                    row.gpuIndex === null ? app.gpuIndex === null : app.gpuIndex === row.gpuIndex);
                  const approved = apps.filter((app) => app.status === 'approved');
                  const occupied = approved.reduce(
                    (sum, app) => sum + overlapSeconds(app, geometry.from, geometry.to), 0);
                  const freePercent = Math.max(0, 100 - (occupied * 1000 / geometry.span) * 100);
                  return (
                    <div key={row.key} className="schedule-row">
                      <div className="schedule-gpu-col">
                        <div className="schedule-gpu-title">
                          <span className="schedule-gpu-badge">{row.label}</span>
                          <b title={row.hint}>{truncate(row.hint || '未指定显卡', 22)}</b>
                        </div>
                        <div className="schedule-gpu-meta">
                          <span className={freePercent >= 50 ? 'level-ok'
                            : freePercent > 0 ? 'level-warn' : 'level-crit'}>
                            空闲 {freePercent.toFixed(0)}%
                          </span>
                          <span>· {apps.length} 条占用</span>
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
                        {apps.length === 0 && <span className="schedule-free">全时段空闲</span>}
                        {apps.map((app) => {
                          const { left, width } = barGeometry(app, geometry.from, geometry.to);
                          const mine = app.userId === auth.user?.id;
                          const activeNow = app.status === 'approved'
                            && new Date(app.startAt).getTime() <= nowMs
                            && new Date(app.endAt).getTime() > nowMs;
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
                              title={`${app.userName ?? app.userAccount} · ${text(app.startAt)} ~ ${text(app.endAt)} · ${STATUS[app.status]?.label ?? app.status}${activeNow ? '（使用中）' : ''} · ${app.purpose}`}
                              onClick={() => setTimelineDetail(app)}
                            >
                              <b>{mine ? '我' : app.userName ?? app.userAccount}</b>
                              <small>
                                {activeNow
                                  ? `使用中 · 至 ${slotTime(app.endAt)}`
                                  : `${slotTime(app.startAt)} – ${slotTime(app.endAt)}`}
                              </small>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="申请记录"
        subtitle={loading ? '加载中…' : `共 ${meta[tab].total} 条`}
        flush
        right={
          <div className="seg">
            {tabs.filter((t) => t.show).map((t) => (
              <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
                {t.label} {t.count > 0 ? `(${t.count})` : ''}
              </button>
            ))}
          </div>
        }
      >
        {visible.length === 0 ? (
          <Empty>{tab === 'pending' ? '当前没有待审核的申请' : '还没有申请记录'}</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 520 }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>申请人</th>
                  <th>服务器</th>
                  <th>GPU</th>
                  <th>使用时段</th>
                  <th>用途</th>
                  <th>状态</th>
                  <th>申请时间</th>
                  <th>审核时间</th>
                  <th>审核意见</th>
                  <th style={{ width: 140 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((app) => (
                  <tr key={app.id}>
                    <td className="num muted">{app.id}</td>
                    <td>
                      <div className="cell-title">{app.userName || app.userAccount}</div>
                      <div className="cell-sub mono">{app.userAccount}</div>
                    </td>
                    <td>
                      {app.serverName ? (
                        <span className="nowrap">{app.serverName}</span>
                      ) : app.serverId === null ? (
                        <span className="muted" title="多服务器升级前的历史记录，未关联具体服务器">
                          未关联（旧记录）
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">{app.gpuIndex === null ? '任意' : app.gpuIndex}</td>
                    <td className="mono muted">{text(app.startAt)}<br />{text(app.endAt)}</td>
                    <td className="cmd" title={app.purpose}>{truncate(app.purpose, 48)}</td>
                    <td>
                      <Chip tone={STATUS[app.status]?.tone ?? ''}>
                        {STATUS[app.status]?.label ?? app.status}
                      </Chip>
                      {app.status === 'released' && (
                        <div className="cell-sub">释放于 {text(app.releasedAt)}</div>
                      )}
                      {app.status === 'cancelled' && app.withdrawnAt && (
                        <div className="cell-sub">撤销于 {text(app.withdrawnAt)}</div>
                      )}
                    </td>
                    <td className="mono muted">{text(app.createdAt)}</td>
                    <td className="mono muted">
                      {text(app.reviewedAt)}
                      {app.reviewerName && <div className="cell-sub">审核人 {app.reviewerName}</div>}
                    </td>
                    <td className="muted" title={app.reviewComment ?? ''}>
                      {app.reviewComment ? truncate(app.reviewComment, 28) : '—'}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {tab === 'pending' && canManage && (
                          <>
                            <button className="btn sm primary" onClick={() => openAction(app, 'approve')}>
                              <IconCheck /> 通过
                            </button>
                            <button className="btn sm danger" onClick={() => openAction(app, 'reject')}>
                              <IconClose /> 驳回
                            </button>
                          </>
                        )}
                        {tab !== 'pending' && app.status === 'pending' && app.userId === auth.user?.id && (
                          <button className="btn sm" onClick={() => openAction(app, 'withdraw')}>
                            撤销申请
                          </button>
                        )}
                        {tab !== 'pending' && app.status === 'approved'
                          && (app.userId === auth.user?.id || canManage) && (
                          <button className="btn sm danger" onClick={() => openAction(app, 'release')}>
                            释放资源
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="pager">
          <span>共 {meta[tab].total} 条</span>
          <span className="spacer" />
          <label className="pager-size">
            每页
            <Select
              size="sm"
              value={String(pageSize)}
              ariaLabel="每页条数"
              options={sizeOptions.map((size) => ({ value: String(size), label: `${size} 条` }))}
              onChange={(value) => changePageSize(Number(value))}
            />
          </label>
          <button className="btn sm" disabled={currentPage <= 1} onClick={() => changePage(currentPage - 1)}>
            上一页
          </button>
          <span className="mono">{currentPage} / {pageCount}</span>
          <button className="btn sm" disabled={currentPage >= pageCount} onClick={() => changePage(currentPage + 1)}>
            下一页
          </button>
        </div>
      </Panel>

      {noticeOpen && (
        <div className="modal-backdrop"
          onMouseDown={(e) => e.target === e.currentTarget && setNoticeOpen(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="GPU 使用须知">
            <div className="modal-head">
              <div className="modal-icon"><IconAlert size={18} /></div>
              <div>
                <h2>GPU 使用须知</h2>
                <p>请阅读并确认以下内容后再提交申请</p>
              </div>
            </div>
            <div className="modal-body">
              <div className="notice-box">
                {notice.split('\n').map((line, index) => (
                  <p key={index}>{line || '\u00A0'}</p>
                ))}
              </div>
              <label className="check">
                <input type="checkbox" checked={noticeAgreed}
                  onChange={(e) => setNoticeAgreed(e.target.checked)} />
                我已阅读并同意以上使用须知
              </label>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setNoticeOpen(false)}>取消</button>
              <button className="btn primary" disabled={!noticeAgreed}
                onClick={() => { setNoticeOpen(false); openForm(); }}>
                同意并继续
              </button>
            </div>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !submitting && setFormOpen(false)}>
          <div className="modal apply-modal" role="dialog" aria-modal="true" aria-label="申请使用 GPU">
            <div className="modal-head">
              <div className="modal-icon"><IconCalendar size={18} /></div>
              <div>
                <h2>申请使用 GPU</h2>
                <p>
                  {server ? `服务器：${server.name} · ` : ''}
                  单次最长 {maxDays} 天，{autoApprove ? '提交后系统自动审核通过' : '提交后等待管理员审核'}
                </p>
              </div>
            </div>
            <div className="modal-body apply-form">
              <div className="apply-steps">
                <span className="done"><i>1</i>使用须知</span>
                <em />
                <span className="active"><i>2</i>填写申请</span>
                <em />
                <span><i>3</i>{autoApprove ? '自动通过' : '等待审核'}</span>
              </div>

              <section className="apply-section">
                <div className="apply-section-head">
                  <b>选择显卡</b>
                  <span>
                    {multiGpu && gpuOptions.length > 1
                      ? `可多选，当前已选 ${gpuSelection.length} 张`
                      : '必须选择具体一张'}
                  </span>
                </div>
                {multiGpu && gpuOptions.length > 1 ? (
                  <div className="gpu-multi">
                    {gpuOptions.map((g) => {
                      const value = String(g.index);
                      const picked = gpuSelection.includes(value);
                      const busyUntil = busyGpuMap.get(g.index);
                      return (
                        <button
                          key={value}
                          type="button"
                          className={`gpu-chip ${picked ? 'active' : ''} ${busyUntil ? 'busy' : ''}`}
                          aria-pressed={picked}
                          aria-disabled={Boolean(busyUntil)}
                          disabled={Boolean(busyUntil)}
                          onClick={() => toggleGpu(value)}
                        >
                          <b>GPU {g.index}</b>
                          <small>{g.name ?? '—'}</small>
                          <i>{busyUntil
                            ? `已有申请至 ${slotTime(busyUntil)}`
                            : picked ? '已选' : '点击选择'}</i>
                        </button>
                      );
                    })}
                    <div className="gpu-multi-actions">
                      <button type="button" className="btn sm ghost"
                        onClick={() => {
                          setPickedSlot(null);
                          setGpuSelection(gpuOptions
                            .filter((g) => !busyGpuMap.has(g.index))
                            .map((g) => String(g.index))
                            .sort((a, b) => Number(a) - Number(b)));
                        }}>
                        全选
                      </button>
                      <button type="button" className="btn sm ghost"
                        onClick={() => { setPickedSlot(null); setGpuSelection([]); }}>
                        清空
                      </button>
                    </div>
                  </div>
                ) : (
                  <Select
                    value={gpuIndex}
                    placeholder="请选择显卡"
                    ariaLabel="选择显卡"
                    options={gpuOptions.map((g) => ({
                      value: String(g.index),
                      label: `GPU ${g.index}`,
                      hint: g.name ?? '',
                    }))}
                    onChange={(value) => { setGpuSelection(value ? [value] : []); setPickedSlot(null); }}
                  />
                )}
              </section>

              <section className="apply-section">
                <div className="apply-section-head">
                  <b>空闲时段</b>
                  <span>
                    {gpuSelection.length > 1 ? '所选显卡共同空闲 · ' : ''}未来 {slotDays} 天 · 点击自动填入
                  </span>
                </div>
                <div className="slot-picker">
                  {slotsLoading && <span className="slot-hint">正在计算空闲时段…</span>}
                  {!slotsLoading && slotsError && (
                    <span className="slot-hint crit">空闲时段加载失败：{slotsError}</span>
                  )}
                  {!slotsLoading && !slotsError && slots.length === 0 && (
                    <span className="slot-hint">
                      {gpuSelection.length > 1
                        ? `所选 ${gpuSelection.length} 张显卡在未来 ${slotDays} 天内没有共同的整段空闲时间，请减少选择或手动设置时间。`
                        : `未来 ${slotDays} 天内该显卡没有可用的整段空闲时间，请手动选择或更换显卡。`}
                    </span>
                  )}
                  {!slotsLoading && slots.slice(0, 8).map((slot) => {
                    const start = new Date(slot.startAt).getTime();
                    const end = new Date(slot.endAt).getTime();
                    return (
                      <button
                        type="button"
                        key={slot.startAt}
                        className={`slot-chip ${pickedSlot === slot.startAt ? 'active' : ''}`}
                        onClick={() => pickSlot(slot)}
                      >
                        <b>{slotTime(slot.startAt)} – {slotTime(slot.endAt)}</b>
                        <small>空闲 {spanText(end - start)} · 点击填入</small>
                      </button>
                    );
                  })}
                  {!slotsLoading && slots.length > 8 && (
                    <span className="slot-hint">共 {slots.length} 个空闲时段，这里显示最早的 8 个。</span>
                  )}
                </div>
              </section>

              <section className="apply-section">
                <div className="apply-section-head">
                  <b>使用时间</b>
                  <span>单次最长 {maxDays} 天</span>
                </div>
              <div className="form-grid">
                <div className="field">
                  <span>开始日期</span>
                  <div className="datetime-pair">
                    <input className="text" type="date" value={startDate}
                      onChange={(e) => setStartDate(e.target.value)} />
                    <input className="text" type="time" step={60} value={startTime}
                      onChange={(e) => setStartTime(e.target.value)} />
                  </div>
                </div>
                <div className="field">
                  <span>结束日期</span>
                  <div className="datetime-pair">
                    <input className="text" type="date" value={endDate}
                      onChange={(e) => setEndDate(e.target.value)} />
                    <input className="text" type="time" step={60} value={endTime}
                      onChange={(e) => setEndTime(e.target.value)} />
                  </div>
                </div>
              </div>
              <div className="quick-durations">
                <span>快捷时长</span>
                {quickDurations.map((preset) => (
                  <button type="button" key={preset.label} onClick={() => applyPreset(preset.hours)}>
                    {preset.label}
                  </button>
                ))}
              </div>
              </section>
              {durationDays !== null && (
                <div className={`apply-summary ${durationDays <= 0 || durationDays > maxDays ? 'invalid' : ''}`}>
                  <div className="apply-summary-range">
                    <span>{rangeLabel(startDate, startTime)}</span>
                    <em>→</em>
                    <span>{rangeLabel(endDate, endTime)}</span>
                  </div>
                  <div className="apply-summary-foot">
                    {durationDays > 0 ? (
                      <>
                        <b>申请时长约 {durationDays.toFixed(2)} 天</b>
                        {gpuSelection.length > 1 && (
                          <small>共 {gpuSelection.length} 张 GPU · 生成 {gpuSelection.length} 条申请</small>
                        )}
                        {durationDays > maxDays
                          ? <small className="level-crit">超过单次上限 {maxDays} 天</small>
                          : <small>单次上限 {maxDays} 天</small>}
                      </>
                    ) : (
                      <b className="level-crit">结束时间必须晚于开始时间</b>
                    )}
                  </div>
                </div>
              )}
              <section className="apply-section">
                <div className="apply-section-head">
                  <b>用途说明</b>
                  <span>至少 3 个字符</span>
                </div>
                <textarea className="text" rows={3} value={purpose} placeholder="例如：LLM 微调实验，数据集 xxx，预计占用显存 12GB"
                  onChange={(e) => setPurpose(e.target.value)} />
              </section>
              {formError && <div className="alert crit">{formError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setFormOpen(false)} disabled={submitting}>取消</button>
              <button className="btn primary" onClick={submit} disabled={submitting}>
                {submitting
                  ? '提交中…'
                  : gpuSelection.length > 1 ? `提交 ${gpuSelection.length} 条申请` : '提交申请'}
              </button>
            </div>
          </div>
        </div>
      )}

      {timelineDetail && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setTimelineDetail(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="申请详情">
            <div className="modal-head">
              <div className="modal-icon"><IconGantt size={18} /></div>
              <div>
                <h2>申请详情 #{timelineDetail.id}</h2>
                <p>{STATUS[timelineDetail.status]?.label ?? timelineDetail.status}</p>
              </div>
            </div>
            <div className="modal-body">
              <KeyValue items={[
                ['申请人', `${timelineDetail.userName ?? ''} (${timelineDetail.userAccount ?? ''})`],
                ['GPU', timelineDetail.gpuIndex === null ? '任意 GPU（历史）' : `GPU ${timelineDetail.gpuIndex}`],
                ['使用时段', `${text(timelineDetail.startAt)} ~ ${text(timelineDetail.endAt)}`],
                ['时长', formatDuration(
                  (new Date(timelineDetail.endAt).getTime() - new Date(timelineDetail.startAt).getTime()) / 1000)],
                ['用途', timelineDetail.purpose],
                ['申请时间', text(timelineDetail.createdAt)],
                ['审核时间', text(timelineDetail.reviewedAt)],
                ['审核人', timelineDetail.reviewerName ?? '—'],
                ['审核意见', timelineDetail.reviewComment ?? '—'],
              ]} />
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setTimelineDetail(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!target}
        title={ACTION_META[action].title}
        description={ACTION_META[action].description}
        fields={target ? [
          { label: '申请编号', value: `#${target.id}` },
          { label: '申请人', value: `${target.userName ?? ''} (${target.userAccount ?? ''})` },
          { label: 'GPU', value: target.gpuIndex === null ? '任意 GPU（历史）' : `GPU ${target.gpuIndex}` },
          { label: '申请时间', value: text(target.createdAt) },
          { label: '审核时间', value: text(target.reviewedAt) },
          { label: '时间段', value: `${text(target.startAt)} ~ ${text(target.endAt)}` },
          { label: '时长', value: formatDuration((new Date(target.endAt).getTime() - new Date(target.startAt).getTime()) / 1000) },
          { label: '用途', value: target.purpose },
        ] : []}
        confirmText={ACTION_META[action].confirm}
        busy={busy}
        error={dialogError}
        extra={action === 'withdraw' || action === 'release' ? undefined : (
          <label className="field">
            <span>审核意见（可选）</span>
            <textarea className="text" rows={3} value={comment}
              placeholder={action === 'approve' ? '例如：已确认资源可用' : '请说明驳回原因'}
              onChange={(e) => setComment(e.target.value)} />
          </label>
        )}
        onCancel={() => !busy && setTarget(null)}
        onConfirm={submitAction}
      />
    </div>
  );
}