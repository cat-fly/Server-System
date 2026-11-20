import { useMemo } from 'react';
import { AreaChart, ChartCard } from '../components/Chart';
import { can } from '../lib/access';
import { SummaryCard as HeadlineCard, SummaryStat as HeadlineStat } from '../components/Summary';
import { Bar, Chip, CoreGrid, Empty, KeyValue, Panel } from '../components/ui';
import type { MetricsState } from '../hooks/useMetrics';
import {
  formatBytes, formatDateTime, formatDuration, formatMiB, formatNumber, formatPercent,
  formatRate, levelOf, truncate,
} from '../lib/format';
import type { AuthStatus, ServerOption, Snapshot } from '../lib/types';

const C = {
  cpu: '#38bdf8',
  load: '#fbbf24',
  mem: '#a78bfa',
  swap: '#f472b6',
  up: '#34d399',
  down: '#60a5fa',
  read: '#fbbf24',
  write: '#fb7185',
};

const BREAKDOWN_LABELS: Record<string, string> = {
  user: '用户态',
  system: '内核态',
  idle: '空闲',
  iowait: 'IO 等待',
  irq: '硬中断',
  softirq: '软中断',
  steal: '被虚拟化窃取',
  nice: '低优先级',
};

export default function DashboardPage({
  metrics, auth, server,
}: {
  metrics: MetricsState;
  auth: AuthStatus;
  server?: ServerOption | null;
}) {
  const { snapshot, history } = metrics;

  const series = useMemo(
    () => ({
      ts: history.map((h) => h.ts),
      cpu: history.map((h) => h.cpu),
      load: history.map((h) => h.load1),
      mem: history.map((h) => h.mem),
      swap: history.map((h) => h.swap),
      up: history.map((h) => h.netUp),
      down: history.map((h) => h.netDown),
      read: history.map((h) => h.diskRead),
      write: history.map((h) => h.diskWrite),
      cpuTemp: history.map((h) => h.cpuTemp),
    }),
    [history],
  );

  if (!snapshot) {
    if (metrics.error) {
      return (
        <div className="col" style={{ gap: 12 }}>
          <div className="alert crit">
            无法从服务器「{server?.name ?? '当前服务器'}」获取数据：{metrics.error}
          </div>
          <div>
            <button className="btn" onClick={metrics.refresh}>重新采集</button>
          </div>
        </div>
      );
    }
    return <Empty>正在建立实时数据流…</Empty>;
  }
  if (snapshot.error) {
    return <div className="alert crit">{snapshot.error}</div>;
  }

  const show = {
    cpu: can(auth, 'dashboard.cpu'),
    memory: can(auth, 'dashboard.memory'),
    disk: can(auth, 'dashboard.disk'),
    network: can(auth, 'dashboard.network'),
    system: can(auth, 'dashboard.system'),
    processes: can(auth, 'dashboard.processes'),
  };
  if (!Object.values(show).some(Boolean)) {
    return (
      <Empty>
        当前角色没有可查看的看板模块，请联系管理员在「角色权限」中分配
        看板：CPU / 内存 / 磁盘 / 网络 / 系统信息 / Top 进程。
      </Empty>
    );
  }

  const { system, cpu, memory, disk, network } = snapshot;
  const rootPartition = disk.partitions.find((p) => p.mountpoint === '/') ?? disk.partitions[0];
  const memLevel = levelOf(memory.virtual.percent);

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>服务器看板</h1>
          <p>
            {server ? `${server.name} · ${server.isLocal ? '本机' : server.ip} · ` : ''}
            {system.platformDetail} · 采样间隔 {snapshot.interval?.toFixed(1)}s ·
            更新于 {new Date(snapshot.ts * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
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
        {system.loadAverage && (
          <Chip tone={levelOf(system.loadAverage[0] / Math.max(1, system.cpuCoresLogical) * 100)}>
            负载 {system.loadAverage.join(' / ')}
          </Chip>
        )}
        <Chip tone={metrics.connected ? 'ok' : 'crit'}>
          {metrics.connected ? '数据流正常' : '数据流中断'}
        </Chip>
      </div>

      {/* ---------------------------------------------------- headline gauges */}
      <div className="grid cols-4">
        {show.cpu && (
        <HeadlineCard
          title="CPU 使用率"
          subtitle={`${system.cpuCoresLogical} 逻辑 / ${system.cpuCoresPhysical} 物理核心`}
          value={cpu.percent}
          label="总使用率"
          stats={<>
            <HeadlineStat label="频率" value={`${cpu.freq.current ?? '—'} MHz`} />
            <HeadlineStat label="上下文切换" value={`${formatNumber(cpu.counters.ctxSwitches)} /s`} />
            <HeadlineStat label="中断" value={`${formatNumber(cpu.counters.interrupts)} /s`} />
          </>}
          footer={<>
            <span className="stat-label nowrap">每核心</span>
            <CoreGrid values={cpu.perCpu} />
            <Chip>{cpu.perCpu.length} 核</Chip>
          </>}
        />
        )}

        {show.memory && (
        <HeadlineCard
          title="内存"
          subtitle={`${formatMiB(memory.virtual.totalMB)} 总量`}
          value={memory.virtual.percent}
          label="已使用"
          color={memLevel === 'ok' ? C.mem : undefined}
          warn={75}
          crit={90}
          stats={<>
            <HeadlineStat label="已用" value={formatMiB(memory.virtual.usedMB)} />
            <HeadlineStat label="可用" value={formatMiB(memory.virtual.availableMB)} />
            <HeadlineStat
              label="交换分区"
              value={formatPercent(memory.swap.percent)}
              bar={memory.swap.percent}
              warn={40}
              crit={70}
              hint={`${formatMiB(memory.swap.usedMB)} / ${formatMiB(memory.swap.totalMB)}`}
            />
          </>}
          footer={<>
            {memory.virtual.cached !== null && <Chip>缓存 {memory.virtual.cached} MB</Chip>}
            {memory.virtual.buffers !== null && <Chip>缓冲 {memory.virtual.buffers} MB</Chip>}
            {memory.swap.total > 0 && (
              <span className="stat-hint mono nowrap">
                in {formatRate(memory.swap.sinRate)} / out {formatRate(memory.swap.soutRate)}
              </span>
            )}
          </>}
        />
        )}

        {show.disk && (
        <HeadlineCard
          title="磁盘"
          subtitle={`${disk.partitions.length} 个挂载点`}
          value={rootPartition?.percent ?? null}
          label="根分区使用率"
          color={C.read}
          warn={80}
          crit={92}
          stats={<>
            <HeadlineStat label="读取" value={formatRate(disk.readRate)} />
            <HeadlineStat label="写入" value={formatRate(disk.writeRate)} />
            <HeadlineStat
              label="根分区"
              value={rootPartition
                ? `${formatBytes(rootPartition.used)} / ${formatBytes(rootPartition.total)}`
                : '—'}
              hint={rootPartition?.mountpoint}
            />
          </>}
          footer={<>
            <Chip>{rootPartition?.fstype ?? '—'}</Chip>
            <Chip>{disk.devices.length} 个块设备</Chip>
            <span className="stat-hint mono nowrap">{truncate(rootPartition?.device ?? '', 20)}</span>
          </>}
        />
        )}

        {show.network && (
        <Panel
          title="网络"
          subtitle={`${network.interfaces.filter((i) => i.isUp).length} 个活跃接口`}
          className="headline-card net-card"
        >
          <div className="net-body">
            <div className="net-rate">
              <span>↓ 接收</span>
              <b>{formatRate(network.recvRate)}</b>
            </div>
            <div className="net-rate">
              <span>↑ 发送</span>
              <b>{formatRate(network.sendRate)}</b>
            </div>
          </div>
          <div className="headline-foot">
            <Chip>{network.connectionTotal} 连接</Chip>
            <Chip>{network.listeningPorts} 监听</Chip>
            <Chip>{network.interfaces.length} 接口</Chip>
          </div>
        </Panel>
        )}
      </div>

      {/* ---------------------------------------------------------- history */}
      {(show.cpu || show.memory || show.network || show.disk) && (
      <div className="grid cols-2">
        {show.cpu && (
        <ChartCard
          title="CPU 使用率趋势"
          subtitle={`最近 ${history.length} 个采样点`}
          legend={[
            { name: 'CPU', color: C.cpu, value: formatPercent(cpu.percent) },
            ...(system.loadAverage ? [{ name: '负载(1m)', color: C.load, value: String(system.loadAverage[0]) }] : []),
          ]}
        >
          <AreaChart
            height={132}
            max={100}
            unit="%"
            timeLabels={series.ts}
            series={[
              { name: 'CPU', color: C.cpu, data: series.cpu },
              ...(system.loadAverage
                ? [{ name: '负载(1m)', color: C.load, data: series.load, dashed: true }]
                : []),
            ]}
          />
        </ChartCard>
        )}

        {show.memory && (
        <ChartCard
          title="内存使用率趋势"
          legend={[
            { name: '物理内存', color: C.mem, value: formatPercent(memory.virtual.percent) },
            { name: '交换分区', color: C.swap, value: formatPercent(memory.swap.percent) },
          ]}
        >
          <AreaChart
            height={132}
            max={100}
            unit="%"
            timeLabels={series.ts}
            series={[
              { name: '物理内存', color: C.mem, data: series.mem },
              { name: '交换分区', color: C.swap, data: series.swap, dashed: true },
            ]}
          />
        </ChartCard>
        )}

        {show.network && (
        <ChartCard
          title="网络吞吐"
          subtitle={`${network.interfaces.filter((i) => i.isUp).length} 个活跃接口`}
          legend={[
            { name: '接收', color: C.down, value: formatRate(network.recvRate) },
            { name: '发送', color: C.up, value: formatRate(network.sendRate) },
          ]}
        >
          <AreaChart
            height={132}
            timeLabels={series.ts}
            format={(v) => formatRate(v)}
            series={[
              { name: '接收', color: C.down, data: series.down },
              { name: '发送', color: C.up, data: series.up },
            ]}
          />
        </ChartCard>
        )}

        {show.disk && (
        <ChartCard
          title="磁盘 I/O 吞吐"
          subtitle={disk.devices.map((d) => d.name).join(', ') || '无块设备计数器'}
          legend={[
            { name: '读取', color: C.read, value: formatRate(disk.readRate) },
            { name: '写入', color: C.write, value: formatRate(disk.writeRate) },
          ]}
        >
          <AreaChart
            height={132}
            timeLabels={series.ts}
            format={(v) => formatRate(v)}
            series={[
              { name: '读取', color: C.read, data: series.read },
              { name: '写入', color: C.write, data: series.write },
            ]}
          />
        </ChartCard>
        )}
      </div>
      )}

      {/* ---------------------------------------------------------- details */}
      {(show.cpu || show.system) && (
      <div className="grid cols-2">
        {show.cpu && (
        <Panel title="CPU 时间分布" subtitle="各状态占比">
          <div className="col" style={{ gap: 9 }}>
            {Object.entries(cpu.breakdown)
              .filter(([, v]) => v > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([key, value]) => (
                <div key={key}>
                  <div className="row between" style={{ marginBottom: 3 }}>
                    <span className="stat-label">{BREAKDOWN_LABELS[key] ?? key}</span>
                    <span className="mono stat-label">{value.toFixed(1)}%</span>
                  </div>
                  <Bar value={value} thin level={key === 'idle' ? 'ok' : undefined}
                    warn={key === 'iowait' ? 20 : 70} crit={key === 'iowait' ? 40 : 90} />
                </div>
              ))}
            {Object.keys(cpu.breakdown).length === 0 && <Empty>无数据</Empty>}
            <div className="row between" style={{ marginTop: 4 }}>
              <Chip>软中断 {formatNumber(cpu.counters.softInterrupts)} /s</Chip>
              <Chip>系统调用 {formatNumber(cpu.counters.syscalls)} /s</Chip>
            </div>
          </div>
        </Panel>
        )}

        {show.system && (
        <Panel title="系统信息">
          <KeyValue
            items={[
              ['主机名', system.hostname],
              ['操作系统', system.os],
              ['内核', system.kernel],
              ['架构', system.machine],
              ['CPU', truncate(system.cpuModel, 46)],
              ['核心', `${system.cpuCoresPhysical} 物理 / ${system.cpuCoresLogical} 逻辑`],
              ['运行时长', formatDuration(system.uptimeSeconds)],
              ['启动时间', formatDateTime(system.bootTime)],
              ['进程数', formatNumber(system.pidCount)],
              ['登录用户', system.users.map((u) => u.name).join(', ') || '无'],
            ]}
          />
        </Panel>
        )}
      </div>
      )}

      {(show.disk || show.network) && (
      <div className="grid cols-2">
        {show.disk && (
        <Panel title="磁盘分区" subtitle={`${disk.partitions.length} 个挂载点`} flush>
          <div className="table-wrap" style={{ maxHeight: 300 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>挂载点</th>
                  <th>设备</th>
                  <th>类型</th>
                  <th className="num">已用</th>
                  <th className="num">总量</th>
                  <th style={{ width: 120 }}>使用率</th>
                </tr>
              </thead>
              <tbody>
                {disk.partitions.map((p) => (
                  <tr key={`${p.device}-${p.mountpoint}`}>
                    <td className="mono">{p.mountpoint}</td>
                    <td className="mono muted">{truncate(p.device, 26)}</td>
                    <td><Chip>{p.fstype}</Chip></td>
                    <td className="num">{formatBytes(p.used)}</td>
                    <td className="num muted">{formatBytes(p.total)}</td>
                    <td>
                      <div className="row" style={{ gap: 7 }}>
                        <span className={`mono stat-label level-${levelOf(p.percent, 80, 92)}`}>
                          {p.percent.toFixed(0)}%
                        </span>
                        <div className="flex1"><Bar value={p.percent} thin warn={80} crit={92} /></div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        )}

        {show.network && (
        <Panel
          title="网络接口"
          subtitle={`${network.connectionTotal} 条连接 · ${network.listeningPorts} 个监听端口${
            network.source === 'host' ? ' · 数据源：宿主机' : ''}`}
          flush
        >
          <div className="table-wrap" style={{ maxHeight: 300 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>接口</th>
                  <th>状态</th>
                  <th>地址</th>
                  <th className="num">↓ 接收</th>
                  <th className="num">↑ 发送</th>
                  <th className="num">错误/丢包</th>
                </tr>
              </thead>
              <tbody>
                {network.interfaces.map((n) => (
                  <tr key={n.name}>
                    <td className="mono">{n.name}</td>
                    <td>
                      <Chip tone={n.isUp ? 'ok' : ''}>{n.isUp ? 'UP' : 'DOWN'}</Chip>
                      {n.speed ? <span className="muted mono" style={{ marginLeft: 5 }}>{n.speed}M</span> : null}
                    </td>
                    <td className="cmd">
                      {n.addresses.filter((a) => a.family === 'IPv4').map((a) => a.address).join(', ') || '—'}
                    </td>
                    <td className="num">{formatRate(n.recvRate)}</td>
                    <td className="num">{formatRate(n.sendRate)}</td>
                    <td className="num muted">
                      {n.errin + n.errout}/{n.dropin + n.dropout}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        )}
      </div>
      )}

      {show.processes && (
      <Panel
        title="资源占用 Top 进程"
        subtitle={`按 CPU 排序，共 ${system.pidCount} 个进程 · 每 ${snapshot.processScan?.interval ?? 5}s 扫描一次`}
        flush
        right={
          <div className="row" style={{ gap: 6 }}>
            {(snapshot.processScan?.seconds ?? 0) > 0 && (
              <Chip>扫描耗时 {(snapshot.processScan.seconds * 1000).toFixed(0)} ms</Chip>
            )}
            <Chip tone="info">前 {snapshot.processes.length} 个</Chip>
          </div>
        }
      >
        <ProcessTable snapshot={snapshot} />
      </Panel>
      )}
    </div>
  );
}

function ProcessTable({ snapshot }: { snapshot: Snapshot }) {
  const details = snapshot.processScan?.details ?? true;
  return (
    <div className="table-wrap" style={{ maxHeight: 380 }}>
      <table className="data">
        <thead>
          <tr>
            <th className="num">PID</th>
            <th>名称</th>
            <th>用户</th>
            {details && <th>状态</th>}
            <th className="num">CPU</th>
            <th className="num">内存</th>
            <th className="num">RSS</th>
            {details && <th className="num">线程</th>}
            <th className="opt-wide">命令行</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.processes.map((p) => (
            <tr key={p.pid}>
              <td className="num muted">{p.pid}</td>
              <td className="mono">{truncate(p.name, 28)}</td>
              <td className="muted">{truncate(p.username, 18)}</td>
              {details && (
                <td>
                  <Chip tone={p.status === 'running' ? 'ok' : p.status === 'zombie' ? 'crit' : ''}>
                    {p.status ?? '—'}
                  </Chip>
                </td>
              )}
              <td className={`num level-${levelOf(p.cpuPercent, 60, 90)}`}>{p.cpuPercent.toFixed(1)}%</td>
              <td className="num">{p.memoryPercent.toFixed(1)}%</td>
              <td className="num muted">{formatBytes(p.memoryRss)}</td>
              {details && <td className="num muted">{p.numThreads ?? '—'}</td>}
              <td className="cmd opt-wide" title={p.cmdline}>{truncate(p.cmdline, 90)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
