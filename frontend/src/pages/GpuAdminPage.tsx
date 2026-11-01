import { useCallback, useEffect, useState } from 'react';
import { IconRefresh, IconSliders } from '../components/Icons';
import { Select } from '../components/Select';
import { Bar, Chip, Empty, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { formatMiB } from '../lib/format';
import type { GpuAdminItem, GpuAdminResponse, ServerOption } from '../lib/types';

type Field = 'visible' | 'applicationEnabled';

function timeText(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export default function GpuAdminPage({
  serverId, servers = [], onSwitchServer,
}: {
  serverId: number | null;
  servers?: ServerOption[];
  onSwitchServer?: (id: number) => void;
}) {
  const toast = useToast();
  const [data, setData] = useState<GpuAdminResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    if (!serverId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setData(await api.gpuAdmin(serverId));
    } catch (err) {
      toast({ tone: 'err', title: '加载 GPU 列表失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast, serverId]);

  useEffect(() => { load(); }, [load]);

  const gpus = data?.gpus ?? [];
  const visibleCount = gpus.filter((gpu) => gpu.visible).length;
  const openCount = gpus.filter((gpu) => gpu.applicationEnabled).length;

  const patch = async (gpu: GpuAdminItem, field: Field) => {
    const key = `${gpu.index}:${field}`;
    const next = !gpu[field];
    setSaving((prev) => ({ ...prev, [key]: true }));
    try {
      const result = await api.updateGpuSetting(gpu.index, { [field]: next }, serverId);
      setData((prev) => prev ? {
        ...prev,
        gpus: prev.gpus.map((row) => (row.index === gpu.index ? { ...row, ...result } : row)),
      } : prev);
      toast({
        tone: 'ok',
        title: `GPU ${gpu.index} 已更新`,
        message: field === 'visible'
          ? (next ? '已恢复在 GPU 看板显示' : '已从看板、图表与任务列表隐藏')
          : (next ? '已开放用户申请' : '已停止接受新的申请'),
      });
    } catch (err) {
      toast({ tone: 'err', title: '保存失败', message: (err as Error).message });
    } finally {
      setSaving((prev) => ({ ...prev, [key]: false }));
    }
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>GPU 管理</h1>
          <p>
            控制每张显卡是否在 GPU 看板显示，以及是否允许用户提交使用申请。
            {data?.serverName ? ` 当前服务器：${data.serverName}。` : ''}
          </p>
        </div>
        <div className="flex1" />
        {servers.length > 1 && (
          <Select
            value={String(serverId ?? '')}
            size="sm"
            title="切换服务器"
            ariaLabel="切换服务器"
            options={servers.map((s) => ({
              value: String(s.id),
              label: s.name,
              hint: s.ip,
              dot: s.status === 'online' ? 'ok' : s.status === 'error' ? 'crit' : '',
            }))}
            onChange={(value) => onSwitchServer?.(Number(value))}
          />
        )}
        <Chip tone="ok">看板显示 {visibleCount}/{gpus.length}</Chip>
        <Chip tone="info">可申请 {openCount}/{gpus.length}</Chip>
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
      </div>

      <Panel
        title="显卡列表"
        subtitle={data?.driver?.driverVersion
          ? `驱动 ${data.driver.driverVersion} · 共 ${gpus.length} 张显卡`
          : `共 ${gpus.length} 张显卡`}
      >
        {loading ? (
          <Empty>正在加载 GPU…</Empty>
        ) : !data?.available || gpus.length === 0 ? (
          <Empty>{data?.reason ?? '未检测到可用的 GPU'}</Empty>
        ) : (
          <div className="gpu-admin-grid">
            {gpus.map((gpu) => {
              const total = gpu.memory.total ?? 0;
              const used = gpu.memory.used ?? 0;
              const memPercent = total > 0 ? (used / total) * 100 : 0;
              const visibleKey = `${gpu.index}:visible`;
              const applyKey = `${gpu.index}:applicationEnabled`;
              return (
                <section
                  key={gpu.index}
                  className={`gpu-admin-card ${gpu.visible ? '' : 'is-hidden'}`}
                >
                  <header className="gpu-admin-head">
                    <span className="schedule-gpu-badge">GPU {gpu.index}</span>
                    <div className="gpu-admin-name">
                      <b title={gpu.name ?? ''}>{gpu.name || '未知显卡'}</b>
                      <small className="mono">{gpu.uuid ?? '—'}</small>
                    </div>
                    <div className="gpu-admin-state">
                      <Chip tone={gpu.visible ? 'ok' : 'crit'}>
                        {gpu.visible ? '看板显示' : '看板隐藏'}
                      </Chip>
                      <Chip tone={gpu.applicationEnabled ? 'info' : 'warn'}>
                        {gpu.applicationEnabled ? '可申请' : '不可申请'}
                      </Chip>
                    </div>
                  </header>

                  <div className="gpu-admin-metrics">
                    <div>
                      <span>利用率</span>
                      <b>{gpu.utilization === null ? '—' : `${gpu.utilization}%`}</b>
                      <Bar value={gpu.utilization ?? 0} thin />
                    </div>
                    <div>
                      <span>显存</span>
                      <b>{formatMiB(used)} / {formatMiB(total)}</b>
                      <Bar value={memPercent} thin />
                    </div>
                    <div>
                      <span>温度</span>
                      <b>{gpu.temperature === null ? '—' : `${gpu.temperature} °C`}</b>
                    </div>
                    <div>
                      <span>功耗</span>
                      <b>{gpu.power.draw === null ? '—' : `${gpu.power.draw} W`}</b>
                    </div>
                  </div>

                  <div className="gpu-admin-toggles">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={gpu.visible}
                      className={`gpu-toggle ${gpu.visible ? 'on' : ''}`}
                      disabled={!!saving[visibleKey]}
                      onClick={() => patch(gpu, 'visible')}
                    >
                      <span className="gpu-toggle-text">
                        <b>在 GPU 看板显示</b>
                        <small>关闭后从看板、实时图表与 GPU 任务列表隐藏</small>
                      </span>
                      <span className="gpu-switch" />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={gpu.applicationEnabled}
                      className={`gpu-toggle ${gpu.applicationEnabled ? 'on' : ''}`}
                      disabled={!!saving[applyKey]}
                      onClick={() => patch(gpu, 'applicationEnabled')}
                    >
                      <span className="gpu-toggle-text">
                        <b>允许用户申请使用</b>
                        <small>关闭后该卡不会出现在申请表单、空闲时段与排期可选显卡中</small>
                      </span>
                      <span className="gpu-switch" />
                    </button>
                  </div>

                  <div className="gpu-admin-foot">
                    <IconSliders size={13} />
                    {gpu.updatedBy
                      ? `上次修改：${gpu.updatedBy} · ${timeText(gpu.updatedAt)}`
                      : '使用默认设置（看板显示、允许申请）'}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </Panel>

      <Panel title="说明">
        <ul className="mygpu-notice">
          <li>两个开关相互独立：可以只在看板隐藏但继续接受申请，也可以继续显示但停止接受申请。</li>
          <li>修改立即生效（最长约 2 秒缓存）；隐藏显卡不会影响正在运行的任务，也不会影响已通过的申请。</li>
          <li>停止接受申请后，用户无法选择该显卡，已有的申请记录与使用时段保持不变。</li>
          <li>该页面需要「管理 GPU 可见性与可用性」（gpu.manage）权限，可在角色权限中分配。</li>
        </ul>
      </Panel>
    </div>
  );
}