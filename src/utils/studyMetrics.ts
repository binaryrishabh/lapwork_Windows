import { getLocalDateKey, type StudySession } from '../types/study';

export interface DailyAggregate {
  dateKey: string;
  totalMs: number;
  count: number;
}

export interface StudyStreaksResult {
  currentStreak: number;
  longestStreak: number;
  activeDaysThisYear: number;
  totalStudyMs: number;
  byDate: Map<string, DailyAggregate>;
}

export function extractDateKey(dateStr?: string | null): string {
  if (!dateStr) return '';
  const part = dateStr.split('T')[0].split(' ')[0].trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(part) ? part : '';
}

export function shiftLocalDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return getLocalDateKey(dt);
}

export function computeStudyStreaks(
  sessions: StudySession[],
  now: Date = new Date(),
): StudyStreaksResult {
  const byDate = new Map<string, DailyAggregate>();
  let totalStudyMs = 0;

  for (const s of sessions) {
    if (s.deletedAt) continue;
    const key = extractDateKey(s.date) || extractDateKey(s.startedAt) || extractDateKey(s.createdAt);
    if (!key) continue;
    const ms = Math.max(0, Number(s.totalMs || 0));
    totalStudyMs += ms;

    const prev = byDate.get(key);
    if (prev) {
      prev.totalMs += ms;
      prev.count += 1;
    } else {
      byDate.set(key, { dateKey: key, totalMs: ms, count: 1 });
    }
  }

  const activeKeys = Array.from(byDate.values())
    .filter((d) => d.totalMs > 0)
    .map((d) => d.dateKey)
    .sort();

  const activeSet = new Set(activeKeys);
  const currentYearPrefix = `${now.getFullYear()}-`;
  const activeDaysThisYear = activeKeys.filter((k) =>
    k.startsWith(currentYearPrefix),
  ).length;

  // Longest streak across all active sorted days
  let longestStreak = 0;
  let runningStreak = 0;
  let prevKey: string | null = null;

  for (const key of activeKeys) {
    if (prevKey && shiftLocalDateKey(prevKey, 1) === key) {
      runningStreak += 1;
    } else {
      runningStreak = 1;
    }
    if (runningStreak > longestStreak) {
      longestStreak = runningStreak;
    }
    prevKey = key;
  }

  // Current streak: count backwards from today (or yesterday if today hasn't started yet)
  const todayKey = getLocalDateKey(now);
  const yesterdayKey = shiftLocalDateKey(todayKey, -1);
  let cursor = activeSet.has(todayKey)
    ? todayKey
    : activeSet.has(yesterdayKey)
      ? yesterdayKey
      : null;

  let currentStreak = 0;
  while (cursor && activeSet.has(cursor)) {
    currentStreak += 1;
    cursor = shiftLocalDateKey(cursor, -1);
  }

  return {
    currentStreak,
    longestStreak,
    activeDaysThisYear,
    totalStudyMs,
    byDate,
  };
}
