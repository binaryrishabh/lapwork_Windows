export interface SplitClockParts {
  prefix: string;
  main: string;
  secs: string;
  fullText: string;
}

/**
 * Splits milliseconds cleanly for Ink & Rule serif clocks:
 * - Under 1 hour: "24" + ":08"
 * - 1 hour or more: "1:24" + ":08"
 * - Overtime: prefix "+" + same split
 */
export function splitInkClock(
  ms: number,
  options?: { plusPrefix?: boolean },
): SplitClockParts {
  const safeMs = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const secStr = `:${String(seconds).padStart(2, '0')}`;
  const mainStr =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}`
      : String(minutes).padStart(2, '0');
  const prefix = options?.plusPrefix ? '+' : '';
  return {
    prefix,
    main: mainStr,
    secs: secStr,
    fullText: `${prefix}${mainStr}${secStr}`,
  };
}

export function splitInkClockSeconds(
  totalSecondsRaw: number,
  options?: { plusPrefix?: boolean },
): SplitClockParts {
  const safeSec =
    typeof totalSecondsRaw === 'number' &&
    Number.isFinite(totalSecondsRaw) &&
    totalSecondsRaw > 0
      ? Math.floor(totalSecondsRaw)
      : 0;
  return splitInkClock(safeSec * 1000, options);
}
