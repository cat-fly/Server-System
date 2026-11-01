import type { ReactNode } from 'react';
import { Bar, Gauge, Panel } from './ui';

/**
 * Shared summary card used by the dashboard and GPU overview.
 * A fixed header / body / footer keeps a row of cards visually aligned.
 */
export function SummaryCard({
  title,
  subtitle,
  value,
  label,
  unit = '%',
  digits = 1,
  max = 100,
  color,
  warn,
  crit,
  stats,
  footer,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  value: number | null;
  label: string;
  unit?: string;
  digits?: number;
  max?: number;
  color?: string;
  warn?: number;
  crit?: number;
  stats: ReactNode;
  footer: ReactNode;
}) {
  return (
    <Panel title={title} subtitle={subtitle} className="headline-card">
      <div className="headline-body">
        <div className="headline-gauge">
          <Gauge
            value={value}
            max={max}
            label={label}
            size={116}
            unit={unit}
            digits={digits}
            color={color}
            warn={warn}
            crit={crit}
          />
        </div>
        <div className="headline-stats">{stats}</div>
      </div>
      <div className="headline-foot">{footer}</div>
    </Panel>
  );
}

export function SummaryStat({
  label,
  value,
  hint,
  bar,
  warn = 70,
  crit = 90,
  level,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  bar?: number | null;
  warn?: number;
  crit?: number;
  level?: 'ok' | 'warn' | 'crit';
}) {
  return (
    <div className="headline-stat">
      <div className="headline-stat-line">
        <span className="stat-label">{label}</span>
        <span className={`headline-value mono ${level ? `level-${level}` : ''}`}>{value}</span>
      </div>
      {bar !== undefined && bar !== null && (
        <Bar value={bar} thin warn={warn} crit={crit} level={level} />
      )}
      {hint && <div className="stat-hint mono">{hint}</div>}
    </div>
  );
}