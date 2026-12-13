export const MAX_VIDEO_DURATION_SECONDS = 24 * 3600;

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

function normalizeVideoInputDigitsAndUnits(raw: string): string {
  let out = raw.replace(/[०-९]/g, (d) => DEVANAGARI_DIGITS[d] ?? d);
  out = out
    .replace(/घंट[ाेो]*/g, 'h ')
    .replace(/मिनट[ों]*/g, 'm ')
    .replace(/सेकंड[ों]*/g, 's ')
    .toLowerCase()
    .trim();
  return out;
}

export function normalizeVideoDurationSeconds(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rounded = Math.round(num);
  if (rounded <= 0) return null;
  return Math.min(MAX_VIDEO_DURATION_SECONDS, rounded);
}

/**
 * Parses flexible lecture video duration strings such as:
 * "1h 45m", "1 hr 45 min", "90m", "90", "1:45" (1h 45m), "1:45:30",
 * "45m 30s", "2 hours", or "1 घंटा 45 मिनट" into integer seconds.
 * Returns null for empty / zero / clear / invalid inputs.
 */
export function parseVideoLengthInput(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const clean = normalizeVideoInputDigitsAndUnits(trimmed);
  if (
    !clean ||
    clean === '0' ||
    clean === 'none' ||
    clean === 'null' ||
    clean === 'clear' ||
    clean === 'remove' ||
    clean === 'हटा दो' ||
    clean === 'hata do'
  ) {
    return null;
  }

  // Reject negative values explicitly
  if (clean.startsWith('-')) return null;

  // Clock formats: H:MM:SS or H:MM (e.g. "1:45" => 1h 45m)
  const hmsMatch = clean.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})$/);
  if (hmsMatch) {
    const h = Number(hmsMatch[1]);
    const m = Number(hmsMatch[2]);
    const s = Number(hmsMatch[3]);
    if (m >= 60 || s >= 60) return null;
    return normalizeVideoDurationSeconds(h * 3600 + m * 60 + s);
  }

  const hmClockMatch = clean.match(/^(\d{1,2}):(\d{1,2})$/);
  if (hmClockMatch) {
    const h = Number(hmClockMatch[1]);
    const m = Number(hmClockMatch[2]);
    if (m >= 60) return null;
    return normalizeVideoDurationSeconds(h * 3600 + m * 60);
  }

  // Labeled units: e.g. "1h 45m", "1 hr 45 min 30s", "2.5 hours", "90m", "45s"
  const unitRe =
    /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b/g;
  let totalSeconds = 0;
  let matchedUnits = 0;
  let leftover = clean;
  let match: RegExpExecArray | null;

  while ((match = unitRe.exec(clean)) !== null) {
    matchedUnits += 1;
    const val = Number(match[1]);
    if (!Number.isFinite(val) || val < 0) return null;
    const full = match[0];
    const unitToken = full.slice(match[1].length).trim();
    if (unitToken.startsWith('h')) {
      totalSeconds += val * 3600;
    } else if (unitToken.startsWith('s')) {
      totalSeconds += val;
    } else {
      totalSeconds += val * 60;
    }
    leftover = leftover.replace(full, ' ');
  }

  if (matchedUnits > 0) {
    // Allow harmless trailing/joining words like "and" / "aur" or standalone trailing minutes after "1h 45"
    const leftoverClean = leftover
      .replace(/\b(?:and|aur|ki|ka|ke)\b/g, ' ')
      .replace(/[,.;]+/g, ' ')
      .trim();
    if (!leftoverClean) {
      return normalizeVideoDurationSeconds(totalSeconds);
    }
    if (/^\d+(?:\.\d+)?$/.test(leftoverClean)) {
      totalSeconds += Number(leftoverClean) * 60;
      return normalizeVideoDurationSeconds(totalSeconds);
    }
    return null;
  }

  // Bare number => minutes (e.g. "90" => 90m => 5400s)
  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const mins = Number(clean);
    return normalizeVideoDurationSeconds(mins * 60);
  }

  return null;
}

/**
 * Compact display formatting for lecture video length, e.g.
 * 6300 -> "1h 45m", 2700 -> "45m", 7200 -> "2h".
 */
export function formatVideoLength(seconds: number | null | undefined): string {
  const safe = normalizeVideoDurationSeconds(seconds);
  if (!safe) return '';

  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;

  if (h > 0) {
    if (m > 0 && s > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${h}h ${m}m`;
    if (s > 0) return `${h}h ${s}s`;
    return `${h}h`;
  }
  if (m > 0) {
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  return `${s}s`;
}

export function formatVideoLengthForSpeech(
  seconds: number | null | undefined,
): string {
  const safe = normalizeVideoDurationSeconds(seconds);
  if (!safe) return '0 minutes';

  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const parts: string[] = [];

  if (h > 0) parts.push(`${h} hour${h === 1 ? '' : 's'}`);
  if (m > 0) parts.push(`${m} minute${m === 1 ? '' : 's'}`);
  if (parts.length === 0 && s > 0) {
    parts.push(`${s} second${s === 1 ? '' : 's'}`);
  }
  return parts.join(' ');
}
