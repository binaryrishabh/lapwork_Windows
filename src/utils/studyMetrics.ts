import {
  getLocalDateKey,
  type ActiveTimerState,
  type ChapterItem,
  type StudySession,
  type StudyTag,
} from '../types/study';
import {
  GATE_DEFAULT_CHAPTERS,
  getChaptersForSubject,
  normalizeChapterSubjectCode,
} from './gateChapters';
import { getActiveTagsFromSettings, getSubjectMeta } from './subjects';

export interface ChapterStatRow {
  key: string;
  chapterId: string | null;
  subject: string;
  name: string;
  isDone: boolean;
  isUnassigned: boolean;
  sortOrder: number;
  totalStudySeconds: number;
  totalStudyMs: number;
  sessionCount: number;
  totalVideoSeconds: number;
  studiedVideoSeconds: number;
  paceRatio: number | null;
}

export interface SubjectChapterStatGroup {
  subject: string;
  meta: StudyTag;
  totalStudySeconds: number;
  totalStudyMs: number;
  sessionCount: number;
  totalVideoSeconds: number;
  doneCount: number;
  totalChaptersCount: number;
  chapters: ChapterStatRow[];
}

export function computeSubjectChapterStats(
  sessions: ReadonlyArray<StudySession>,
  chapters: ReadonlyArray<ChapterItem>,
  activeTagsOrJson?: readonly StudyTag[] | string,
): SubjectChapterStatGroup[] {
  const activeTags =
    typeof activeTagsOrJson === 'string'
      ? getActiveTagsFromSettings(activeTagsOrJson)
      : activeTagsOrJson;

  const groupsMap = new Map<
    string,
    {
      subject: string;
      rowsByNameLower: Map<string, ChapterStatRow>;
    }
  >();

  const ensureGroup = (rawSubject: string) => {
    const subject = normalizeChapterSubjectCode(rawSubject);
    const key = subject.toLowerCase();
    let group = groupsMap.get(key);
    if (!group) {
      group = {
        subject,
        rowsByNameLower: new Map(),
      };
      groupsMap.set(key, group);
    }
    return group;
  };

  // Seed catalog chapters first (preserves sortOrder + isDone)
  for (const ch of chapters) {
    if (!ch.name || !ch.name.trim()) continue;
    const group = ensureGroup(ch.subject);
    const cleanName = ch.name.trim();
    const nameKey = cleanName.toLowerCase();
    if (!group.rowsByNameLower.has(nameKey)) {
      group.rowsByNameLower.set(nameKey, {
        key: `${group.subject.toLowerCase()}::${nameKey}`,
        chapterId: ch.id,
        subject: group.subject,
        name: cleanName,
        isDone: Boolean(ch.isDone),
        isUnassigned: false,
        sortOrder: ch.sortOrder,
        totalStudySeconds: 0,
        totalStudyMs: 0,
        sessionCount: 0,
        totalVideoSeconds: 0,
        studiedVideoSeconds: 0,
        paceRatio: null,
      });
    }
  }

  // Aggregate active sessions into their matching chapter (or Unassigned bucket)
  for (const s of sessions) {
    if (s.deletedAt) continue;
    const group = ensureGroup(s.subject || 'General');
    const cleanChap =
      typeof s.chapter === 'string' && s.chapter.trim()
        ? s.chapter.trim()
        : null;
    const isUnassigned = !cleanChap;
    const rowName = cleanChap || 'Unassigned';
    const rowKey = isUnassigned ? '__unassigned__' : rowName.toLowerCase();

    let row = group.rowsByNameLower.get(rowKey);
    if (!row) {
      row = {
        key: `${group.subject.toLowerCase()}::${rowKey}`,
        chapterId: null,
        subject: group.subject,
        name: rowName,
        isDone: false,
        isUnassigned,
        sortOrder: isUnassigned ? 999_999 : 50_000 + group.rowsByNameLower.size,
        totalStudySeconds: 0,
        totalStudyMs: 0,
        sessionCount: 0,
        totalVideoSeconds: 0,
        studiedVideoSeconds: 0,
        paceRatio: null,
      };
      group.rowsByNameLower.set(rowKey, row);
    }

    const ms = Math.max(0, Number(s.totalMs || 0));
    row.totalStudyMs += ms;
    row.sessionCount += 1;

    const vidSec = Number(s.videoDurationSeconds || 0);
    if (Number.isFinite(vidSec) && vidSec > 0) {
      row.totalVideoSeconds += vidSec;
      row.studiedVideoSeconds += ms / 1000;
    }
  }

  const gateOrder = Object.keys(GATE_DEFAULT_CHAPTERS);
  const groups: SubjectChapterStatGroup[] = [];

  for (const group of groupsMap.values()) {
    const rows = Array.from(group.rowsByNameLower.values()).map((r) => {
      const totalStudySeconds = Math.round(r.totalStudyMs / 1000);
      const paceRatio =
        r.totalVideoSeconds > 0
          ? r.studiedVideoSeconds / r.totalVideoSeconds
          : null;
      return {
        ...r,
        totalStudySeconds,
        paceRatio,
      };
    });

    rows.sort((a, b) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name);
    });

    const totalStudyMs = rows.reduce((sum, r) => sum + r.totalStudyMs, 0);
    const totalVideoSeconds = rows.reduce(
      (sum, r) => sum + r.totalVideoSeconds,
      0,
    );
    const sessionCount = rows.reduce((sum, r) => sum + r.sessionCount, 0);
    const catalogRows = rows.filter((r) => !r.isUnassigned);
    const doneCount = catalogRows.filter((r) => r.isDone).length;

    groups.push({
      subject: group.subject,
      meta: getSubjectMeta(group.subject, activeTags),
      totalStudySeconds: Math.round(totalStudyMs / 1000),
      totalStudyMs,
      sessionCount,
      totalVideoSeconds,
      doneCount,
      totalChaptersCount: catalogRows.length,
      chapters: rows,
    });
  }

  groups.sort((a, b) => {
    const aHasActivity = a.totalStudyMs > 0 || a.doneCount > 0;
    const bHasActivity = b.totalStudyMs > 0 || b.doneCount > 0;
    if (aHasActivity !== bHasActivity) return aHasActivity ? -1 : 1;
    if (a.totalStudyMs !== b.totalStudyMs) {
      return b.totalStudyMs - a.totalStudyMs;
    }
    const aGateIdx = gateOrder.indexOf(a.subject);
    const bGateIdx = gateOrder.indexOf(b.subject);
    if (aGateIdx >= 0 && bGateIdx >= 0) return aGateIdx - bGateIdx;
    if (aGateIdx >= 0) return -1;
    if (bGateIdx >= 0) return 1;
    return a.meta.label.localeCompare(b.meta.label);
  });

  return groups;
}

export function computeSingleChapterStats(
  sessions: ReadonlyArray<StudySession>,
  chapters: ReadonlyArray<ChapterItem>,
  chapterName: string,
  subject?: string | null,
  activeTimer?: ActiveTimerState | null,
  nowMs: number = Date.now(),
): {
  subject: string | null;
  chapterName: string;
  totalStudyMs: number;
  sessionCount: number;
  isDone: boolean;
} {
  const targetLower = (chapterName || '').trim().toLowerCase();
  const targetSubLower = subject
    ? normalizeChapterSubjectCode(subject).toLowerCase()
    : null;

  let totalStudyMs = 0;
  let sessionCount = 0;

  for (const s of sessions) {
    if (s.deletedAt) continue;
    if (!s.chapter || s.chapter.trim().toLowerCase() !== targetLower) continue;
    if (
      targetSubLower &&
      normalizeChapterSubjectCode(s.subject || 'General').toLowerCase() !==
        targetSubLower
    ) {
      continue;
    }
    totalStudyMs += Math.max(0, Number(s.totalMs || 0));
    sessionCount += 1;
  }

  if (
    activeTimer &&
    activeTimer.chapter &&
    activeTimer.chapter.trim().toLowerCase() === targetLower &&
    (!targetSubLower ||
      normalizeChapterSubjectCode(activeTimer.subject || 'General').toLowerCase() ===
        targetSubLower)
  ) {
    const activeMs =
      activeTimer.status === 'running' && activeTimer.startedAtEpochMs !== null
        ? Math.max(
            0,
            activeTimer.accumulatedMs +
              Math.max(0, nowMs - activeTimer.startedAtEpochMs),
          )
        : Math.max(0, activeTimer.accumulatedMs);
    if (activeMs > 0 || activeTimer.status !== 'idle') {
      totalStudyMs += activeMs;
      if (activeMs >= 1000) {
        sessionCount += 1;
      }
    }
  }

  const catalogList = subject
    ? getChaptersForSubject(chapters, subject)
    : chapters;
  const matchedCatalog = catalogList.find(
    (c) => c.name.trim().toLowerCase() === targetLower,
  );

  return {
    subject: matchedCatalog?.subject ?? (subject || null),
    chapterName: matchedCatalog?.name ?? chapterName.trim(),
    totalStudyMs,
    sessionCount,
    isDone: Boolean(matchedCatalog?.isDone),
  };
}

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
