/**
 * Formats milliseconds as HH:MM:SS for hero clocks and timers.
 */
export function formatClock(ms: number | null | undefined): string {
  const safeMs = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Formats milliseconds into compact human-readable durations.
 * Examples: 3661000 -> "1h 1m" | 60000 -> "1m" | 5000 -> "5s"
 */
export function formatMs(
  ms: number | null | undefined,
  includeZeroUnit = false,
): string {
  if (ms == null || Number.isNaN(ms) || ms <= 0) {
    return includeZeroUnit ? '0m' : '0s';
  }

  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

export function formatMinutesRounded(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms) || ms <= 0) return '0m';
  const mins = Math.round(ms / 60_000);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${mins}m`;
}

export function formatHoursDecimal(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0h';
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

export function formatGoalHours(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '0h';
  const hours = ms / 3_600_000;
  const rounded = Math.round(hours * 10) / 10;
  return `${rounded}h`;
}

export function formatShortDate(dateKey: string): string {
  const clean = dateKey.split('T')[0];
  const d = new Date(`${clean}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateKey;
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function formatFullDate(dateKey: string): string {
  const clean = dateKey.split('T')[0];
  const d = new Date(`${clean}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateKey;
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatTimeRange(
  startedAt?: string,
  endedAt?: string,
  fallbackIso?: string,
): string {
  const startStr = startedAt || fallbackIso;
  const endStr = endedAt;
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };
  const s = startStr ? fmt(startStr) : '';
  const e = endStr ? fmt(endStr) : '';
  if (s && e) return `${s} – ${e}`;
  if (s) return s;
  if (e) return e;
  return 'Logged';
}
