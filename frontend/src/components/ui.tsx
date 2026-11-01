import type { ReactNode } from 'react';
import { levelOf } from '../lib/format';

export function Panel({
  title,
  subtitle,
  right,
  children,
  className = '',
  flush = false,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={`panel ${flush ? 'flush' : ''} ${className}`.trim()}>
      {(title || right) && (
        <div className="panel-head" style={flush ? { padding: '12px 14px 0' } : undefined}>
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <div className="panel-sub">{subtitle}</div>}
          </div>
          <div className="spacer" />
          {right}
        </div>
      )}
      {flush ? <div>{children}</div> : children}
    </section>
  );
}

export function Stat({
  label,
  value,
  unit,
  hint,
  level,
  small,
}: {
  label?: ReactNode;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  level?: 'ok' | 'warn' | 'crit';
  small?: boolean;
}) {
  return (
    <div className="stat">
      {label !== undefined && <div className="stat-label">{label}</div>}
      <div className={`stat-value ${small ? 'sm' : ''} ${level ? `level-${level}` : ''}`}>
        {value}
        {unit && <span className="stat-unit">{unit}</span>}
      </div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Bar({
  value,
  level,
  thin,
  warn = 70,
  crit = 90,
}: {
  value: number | null | undefined;
  level?: 'ok' | 'warn' | 'crit';
  thin?: boolean;
  warn?: number;
  crit?: number;
}) {
  const resolved = level ?? levelOf(value ?? 0, warn, crit);
  const width = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className={`bar ${resolved} ${thin ? 'thin' : ''}`}>
      <i style={{ width: `${width}%` }} />
    </div>
  );
}

export function Chip({
  children,
  tone = '',
  title,
}: {
  children: ReactNode;
  tone?: 'ok' | 'warn' | 'crit' | 'info' | '';
  title?: string;
}) {
  return (
    <span className={`chip ${tone}`} title={title}>
      {children}
    </span>
  );
}

export function CoreGrid({ values }: { values: number[] }) {
  if (!values.length) return <div className="empty">无每核心数据</div>;
  return (
    <div className="coregrid">
      {values.map((v, i) => (
        <i
          key={i}
          className={levelOf(v)}
          style={{ ['--h' as string]: `${Math.max(2, Math.min(100, v))}%` }}
          title={`核心 ${i}: ${v.toFixed(1)}%`}
        />
      ))}
    </div>
  );
}

interface GaugeProps {
  value: number | null | undefined;
  max?: number;
  label?: string;
  size?: number;
  color?: string;
  unit?: string;
  digits?: number;
  secondary?: string;
  warn?: number;
  crit?: number;
}

export function Gauge({
  value,
  max = 100,
  label,
  size = 128,
  color,
  unit = '%',
  digits = 1,
  secondary,
  warn = 70,
  crit = 90,
}: GaugeProps) {
  const ratio = Math.max(0, Math.min(1, (value ?? 0) / max));
  const percentOfMax = ratio * 100;
  const stroke = 9;
  const radius = (size - stroke * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const sweep = 0.75;
  const dash = circumference * sweep;
  const level = levelOf(percentOfMax, warn, crit);
  const resolved =
    color ??
    (level === 'crit' ? 'var(--crit)' : level === 'warn' ? 'var(--warn)' : 'var(--accent)');

  return (
    <div className="gauge" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(135deg)' }}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--panel-2)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference}`}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={resolved}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash * ratio} ${circumference}`}
          style={{ transition: 'stroke-dasharray 0.55s cubic-bezier(0.22,1,0.36,1), stroke 0.3s' }}
        />
      </svg>
      <div className="gauge-center">
        <div className="gauge-value" style={{ color: resolved }}>
          {value === null || value === undefined ? '—' : value.toFixed(digits)}
          <span className="stat-unit">{unit}</span>
        </div>
        {label && <div className="gauge-label">{label}</div>}
        {secondary && <div className="gauge-label mono">{secondary}</div>}
      </div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function KeyValue({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v], i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
