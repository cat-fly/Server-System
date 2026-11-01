import { useId, useMemo, useRef, useState } from 'react';

export interface Series {
  name: string;
  color: string;
  data: (number | null)[];
  dashed?: boolean;
}

interface AreaChartProps {
  series: Series[];
  height?: number;
  max?: number | null;
  min?: number;
  unit?: string;
  format?: (value: number) => string;
  fill?: boolean;
  gridLines?: number;
  timeLabels?: (number | null)[];
  precision?: number;
}

const VB_WIDTH = 1000;

interface Segment {
  d: string;
  x0: number;
  x1: number;
}

function buildSegments(data: (number | null)[], scaleY: (v: number) => number): Segment[] {
  const segments: Segment[] = [];
  let points: string[] = [];
  let x0 = 0;
  let x1 = 0;
  const step = data.length > 1 ? VB_WIDTH / (data.length - 1) : VB_WIDTH;

  const flush = () => {
    if (points.length) segments.push({ d: points.join(' '), x0, x1 });
    points = [];
  };

  data.forEach((value, i) => {
    const x = i * step;
    if (value === null || value === undefined || Number.isNaN(value)) {
      flush();
      return;
    }
    if (points.length === 0) x0 = x;
    x1 = x;
    points.push(`${points.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${scaleY(value).toFixed(2)}`);
  });
  flush();
  return segments;
}

export function AreaChart({
  series,
  height = 110,
  max,
  min = 0,
  unit = '',
  format,
  fill = true,
  gridLines = 3,
  timeLabels,
  precision = 1,
}: AreaChartProps) {
  const gradientId = useId().replace(/:/g, '');
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; index: number } | null>(null);

  const length = Math.max(...series.map((s) => s.data.length), 0);

  const { upper, auto } = useMemo(() => {
    if (max !== null && max !== undefined) return { upper: max, auto: false };
    let peak = 0;
    for (const s of series) {
      for (const v of s.data) {
        if (v !== null && v !== undefined && v > peak) peak = v;
      }
    }
    if (peak <= 0) return { upper: 1, auto: true };
    const magnitude = 10 ** Math.floor(Math.log10(peak));
    const rounded = Math.ceil(peak / (magnitude / 2)) * (magnitude / 2);
    return { upper: rounded * 1.12, auto: true };
  }, [series, max]);

  const scaleY = (v: number) => {
    const span = upper - min || 1;
    const clamped = Math.max(min, Math.min(upper, v));
    return height - ((clamped - min) / span) * height;
  };

  const fmt = format ?? ((v: number) => `${v.toFixed(precision)}${unit}`);

  const onMove = (event: React.MouseEvent) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || length === 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    setHover({ x: ratio * rect.width, index: Math.round(ratio * (length - 1)) });
  };

  return (
    <div
      className="chart"
      ref={wrapRef}
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
    >
      <svg viewBox={`0 0 ${VB_WIDTH} ${height}`} preserveAspectRatio="none" height={height}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={i} id={`${gradientId}-g${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.34" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0.02" />
            </linearGradient>
          ))}
        </defs>

        <g className="chart-grid">
          {Array.from({ length: gridLines + 1 }, (_, i) => {
            const y = (height / gridLines) * i;
            return <line key={i} x1="0" y1={y} x2={VB_WIDTH} y2={y} />;
          })}
        </g>

        {series.map((s, i) => {
          const segments = buildSegments(s.data, scaleY);
          return (
            <g key={s.name + i}>
              {fill &&
                segments.map((seg, j) => (
                  <path
                    key={`f${j}`}
                    d={`${seg.d} L${seg.x1.toFixed(2)},${height} L${seg.x0.toFixed(2)},${height} Z`}
                    fill={`url(#${gradientId}-g${i})`}
                    stroke="none"
                  />
                ))}
              {segments.map((seg, j) => (
                <path
                  key={`l${j}`}
                  d={seg.d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  strokeDasharray={s.dashed ? '4 3' : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          );
        })}
      </svg>

      {hover && length > 0 && (
        <>
          <div className="chart-cursor" style={{ left: hover.x }} />
          <div className="chart-tooltip" style={{ left: hover.x, top: 6 }}>
            {timeLabels && timeLabels[hover.index] != null && (
              <div style={{ color: 'var(--text-mute)', marginBottom: 2 }}>
                {new Date((timeLabels[hover.index] as number) * 1000).toLocaleTimeString('zh-CN', {
                  hour12: false,
                })}
              </div>
            )}
            {series.map((s) => {
              const value = s.data[hover.index];
              return (
                <div key={s.name} style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                  <i
                    style={{
                      width: 7, height: 7, borderRadius: 2, background: s.color, display: 'inline-block',
                    }}
                  />
                  <span style={{ color: 'var(--text-dim)' }}>{s.name}</span>
                  <b style={{ marginLeft: 'auto' }}>{value === null || value === undefined ? '—' : fmt(value)}</b>
                </div>
              );
            })}
            {auto && (
              <div style={{ color: 'var(--text-mute)', marginTop: 2, fontSize: 10 }}>
                峰值刻度 {fmt(upper)}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

interface SparklineProps {
  data: (number | null)[];
  color?: string;
  height?: number;
  max?: number;
}

export function Sparkline({ data, color = 'var(--accent)', height = 30, max = 100 }: SparklineProps) {
  const id = useId().replace(/:/g, '');
  if (!data.length) return <svg height={height} viewBox={`0 0 ${VB_WIDTH} ${height}`} preserveAspectRatio="none" />;
  const scaleY = (v: number) => height - (Math.max(0, Math.min(max, v)) / max) * height;
  const segments = buildSegments(data, scaleY);
  return (
    <svg height={height} viewBox={`0 0 ${VB_WIDTH} ${height}`} preserveAspectRatio="none" style={{ width: '100%' }}>
      <defs>
        <linearGradient id={`${id}-s`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {segments.map((seg, i) => (
        <path
          key={`sf${i}`}
          d={`${seg.d} L${seg.x1.toFixed(2)},${height} L${seg.x0.toFixed(2)},${height} Z`}
          fill={`url(#${id}-s)`}
        />
      ))}
      {segments.map((seg, i) => (
        <path key={`sl${i}`} d={seg.d} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

interface ChartCardProps {
  title: string;
  subtitle?: string;
  legend?: { name: string; color: string; value?: string }[];
  children: React.ReactNode;
  right?: React.ReactNode;
  style?: React.CSSProperties;
}

export function ChartCard({ title, subtitle, legend, children, right, style }: ChartCardProps) {
  return (
    <div className="panel" style={style}>
      <div className="panel-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <div className="panel-sub">{subtitle}</div>}
        </div>
        <div className="spacer" />
        {right}
      </div>
      {children}
      {legend && legend.length > 0 && (
        <div className="chart-legend" style={{ marginTop: 9 }}>
          {legend.map((l) => (
            <span key={l.name}>
              <i style={{ background: l.color }} />
              {l.name}
              {l.value && <b className="mono" style={{ color: 'var(--text)' }}>{l.value}</b>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
