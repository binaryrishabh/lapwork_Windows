import type { StudySession, TimerStatus } from '../types/study';
import { getLocalDateKey } from '../types/study';
import { extractDateKey } from './studyMetrics';

export interface DayRuleSegment {
  id: string;
  kind: 'saved' | 'active' | 'overtime';
  session?: StudySession;
  title: string;
  subject: string;
  durationSeconds: number;
  startOffsetSeconds: number;
  leftPct: number;
  widthPct: number;
  startTimeLabel: string;
}

export interface DayRuleTick {
  hour: number;
  leftPct: number;
  showLabel: boolean;
  label: string;
}

export interface DayRuleModel {
  savedSeconds: number;
  activeSeconds: number;
  overtimeSeconds: number;
  totalSeconds: number;
  goalSeconds: number;
  domainSeconds: number;
  goalPct: number;
  segments: DayRuleSegment[];
  hourTicks: DayRuleTick[];
}

function formatTimeShort(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function sessionSortTime(s: StudySession): string {
  return s.startedAt || s.createdAt || s.endedAt || '';
}

/**
 * Pure chronological Day Rule computation:
 * Places today's saved study sessions + optional running/paused active study session
 * (splitting Pomodoro overtime beyond targetSeconds cleanly) across domainSeconds = max(goalSeconds, totalSeconds).
 */
export function computeDayRuleModel(params: {
  sessions: ReadonlyArray<StudySession>;
  todayKey?: string;
  goalSeconds: number;
  activeStatus?: TimerStatus;
  activeNetMs?: number;
  activeTargetSeconds?: number;
  activeOvertimeSeconds?: number;
  activeTitle?: string;
  activeSubject?: string;
  activeStartedAtIso?: string | null;
  nowMs?: number;
}): DayRuleModel {
  const nowMs = params.nowMs ?? Date.now();
  const todayKey = params.todayKey || getLocalDateKey(new Date(nowMs));
  const safeGoalSeconds = Math.max(
    1800,
    Math.round(Number.isFinite(params.goalSeconds) ? params.goalSeconds : 0),
  );

  const todaySaved = params.sessions
    .filter((s) => {
      if (s.deletedAt) return false;
      const key =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);
      return key === todayKey && Math.max(0, Number(s.totalMs || 0)) > 0;
    })
    .slice()
    .sort((a, b) => sessionSortTime(a).localeCompare(sessionSortTime(b)));

  const savedSeconds = todaySaved.reduce(
    (sum, s) => sum + Math.max(0, Math.round(s.totalMs / 1000)),
    0,
  );

  const hasActiveStudy =
    params.activeStatus &&
    params.activeStatus !== 'idle' &&
    (params.activeNetMs ?? 0) >= 1000;

  const rawActiveSec = hasActiveStudy
    ? Math.max(0, Math.round((params.activeNetMs ?? 0) / 1000))
    : 0;
  const overtimeSeconds = hasActiveStudy
    ? Math.min(rawActiveSec, Math.max(0, Math.round(params.activeOvertimeSeconds ?? 0)))
    : 0;
  const activeBaseSeconds = Math.max(0, rawActiveSec - overtimeSeconds);

  const totalSeconds = savedSeconds + rawActiveSec;
  const domainSeconds = Math.max(safeGoalSeconds, totalSeconds);

  const segments: DayRuleSegment[] = [];
  let cursorSec = 0;

  for (const s of todaySaved) {
    const durSec = Math.max(0, Math.round(s.totalMs / 1000));
    if (durSec <= 0) continue;
    const leftPct = (cursorSec / domainSeconds) * 100;
    const widthPct = (durSec / domainSeconds) * 100;
    segments.push({
      id: s.id,
      kind: 'saved',
      session: s,
      title: (s.name || '').trim() || 'Untitled session',
      subject: (s.subject || '').trim() || 'General',
      durationSeconds: durSec,
      startOffsetSeconds: cursorSec,
      leftPct,
      widthPct,
      startTimeLabel: formatTimeShort(s.startedAt || s.createdAt),
    });
    cursorSec += durSec;
  }

  if (activeBaseSeconds > 0) {
    segments.push({
      id: 'active-base',
      kind: 'active',
      title: (params.activeTitle || '').trim() || 'Active session',
      subject: (params.activeSubject || '').trim() || 'General',
      durationSeconds: activeBaseSeconds,
      startOffsetSeconds: cursorSec,
      leftPct: (cursorSec / domainSeconds) * 100,
      widthPct: (activeBaseSeconds / domainSeconds) * 100,
      startTimeLabel: formatTimeShort(params.activeStartedAtIso),
    });
    cursorSec += activeBaseSeconds;
  }

  if (overtimeSeconds > 0) {
    segments.push({
      id: 'active-overtime',
      kind: 'overtime',
      title: (params.activeTitle || '').trim() || 'Active session',
      subject: (params.activeSubject || '').trim() || 'General',
      durationSeconds: overtimeSeconds,
      startOffsetSeconds: cursorSec,
      leftPct: (cursorSec / domainSeconds) * 100,
      widthPct: (overtimeSeconds / domainSeconds) * 100,
      startTimeLabel: formatTimeShort(params.activeStartedAtIso),
    });
    cursorSec += overtimeSeconds;
  }

  const maxHour = Math.floor(domainSeconds / 3600);
  const hourTicks: DayRuleTick[] = [];
  for (let h = 0; h <= maxHour; h++) {
    const leftPct = Math.min(100, ((h * 3600) / domainSeconds) * 100);
    const showLabel = h === 0 || h % 2 === 0;
    hourTicks.push({
      hour: h,
      leftPct,
      showLabel,
      label: h === 0 ? '0' : `${h}h`,
    });
  }

  return {
    savedSeconds,
    activeSeconds: rawActiveSec,
    overtimeSeconds,
    totalSeconds,
    goalSeconds: safeGoalSeconds,
    domainSeconds,
    goalPct: Math.min(100, (safeGoalSeconds / domainSeconds) * 100),
    segments,
    hourTicks,
  };
}
