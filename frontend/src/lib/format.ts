export function formatBytes(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const abs = Math.abs(value);
  if (abs < 1024) return `${value.toFixed(0)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let scaled = value / 1024;
  let unit = 0;
  while (Math.abs(scaled) >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${scaled.toFixed(digits)} ${units[unit]}`;
}

export function formatRate(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${formatBytes(value, digits)}/s`;
}

export function formatMiB(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (value < 1024) return `${value.toFixed(0)} MiB`;
  return `${(value / 1024).toFixed(digits)} GiB`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds < 0) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}天 ${h}小时 ${m}分`;
  if (h > 0) return `${h}小时 ${m}分 ${s}秒`;
  if (m > 0) return `${m}分 ${s}秒`;
  return `${s}秒`;
}

export function formatClock(tsSeconds: number | null | undefined): string {
  if (!tsSeconds) return '—';
  return new Date(tsSeconds * 1000).toLocaleTimeString('zh-CN', { hour12: false });
}

export function formatDateTime(tsSeconds: number | null | undefined): string {
  if (!tsSeconds) return '—';
  return new Date(tsSeconds * 1000).toLocaleString('zh-CN', { hour12: false });
}

/** Maps a 0-100 style value onto a status colour token. */
export function levelOf(value: number | null | undefined, warn = 70, crit = 90): 'ok' | 'warn' | 'crit' {
  if (value === null || value === undefined || Number.isNaN(value)) return 'ok';
  if (value >= crit) return 'crit';
  if (value >= warn) return 'warn';
  return 'ok';
}

export function truncate(text: string | null | undefined, max = 80): string {
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
