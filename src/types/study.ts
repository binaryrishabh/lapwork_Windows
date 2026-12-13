export interface StudyTag {
  code: string;
  label: string;
  colorToken: string;
  custom?: boolean;
}

export type GateSubject = StudyTag;

export type TagPresetPack = 'focus' | 'gate' | 'all';

export const FOCUS_PRESET_TAGS: readonly StudyTag[] = [
  { code: 'Work', label: 'Deep Work', colorToken: 'subject-os' },
  { code: 'Code', label: 'Coding', colorToken: 'subject-algo' },
  { code: 'Study', label: 'Study', colorToken: 'subject-em' },
  { code: 'Read', label: 'Reading', colorToken: 'subject-dm' },
  { code: 'Write', label: 'Writing', colorToken: 'subject-dbms' },
  { code: 'Rev', label: 'Revision', colorToken: 'subject-rev' },
  { code: 'Plan', label: 'Planning', colorToken: 'subject-ga' },
  { code: 'General', label: 'General', colorToken: 'subject-general' },
] as const;

export const GATE_SUBJECTS: readonly StudyTag[] = [
  { code: 'EM', label: 'Engg. Math', colorToken: 'subject-em' },
  { code: 'DM', label: 'Discrete Math', colorToken: 'subject-dm' },
  { code: 'GA', label: 'General Aptitude', colorToken: 'subject-ga' },
  { code: 'C', label: 'C Prog', colorToken: 'subject-c' },
  { code: 'DS', label: 'Data Structures', colorToken: 'subject-ds' },
  { code: 'Algo', label: 'Algorithms', colorToken: 'subject-algo' },
  { code: 'DL', label: 'Digital Logic', colorToken: 'subject-dl' },
  { code: 'COA', label: 'Comp. Org.', colorToken: 'subject-coa' },
  { code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' },
  { code: 'DBMS', label: 'Databases', colorToken: 'subject-dbms' },
  { code: 'CN', label: 'Comp. Networks', colorToken: 'subject-cn' },
  { code: 'TOC', label: 'Theory of Comp.', colorToken: 'subject-toc' },
  { code: 'CD', label: 'Compiler Design', colorToken: 'subject-cd' },
  { code: 'Rev', label: 'Revision', colorToken: 'subject-rev' },
  { code: 'General', label: 'General', colorToken: 'subject-general' },
] as const;

export type SyncStatus = 'pending' | 'synced';

export type SessionItemType =
  | 'Lecture'
  | 'Annotated Notes'
  | 'PYQ'
  | 'HW'
  | 'Revision';

export interface StudyLap {
  id: string;
  number: number;
  time: number;
  split: number;
  note: string;
  flagged: boolean;
  timestamp: string;
}

export interface StudyDistraction {
  id: string;
  name: string;
  startMs: number;
  durationMs: number;
  note: string;
  timestamp: string;
}

export interface ChapterItem {
  id: string;
  subject: string;
  name: string;
  isDone: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudySession {
  id: string;
  name: string;
  subject: string;
  chapter?: string | null;
  date: string;
  startedAt: string;
  endedAt: string;
  rawMs: number;
  subtractedMs: number;
  subtractedSeconds?: number;
  totalMs: number;
  note: string;
  videoDurationSeconds?: number | null;
  itemType?: SessionItemType | null;
  notesDone?: boolean | null;
  laps?: StudyLap[];
  distractions?: StudyDistraction[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncStatus: SyncStatus;
  deviceId: string;
}

export type TimerStatus = 'idle' | 'running' | 'paused';

export type TimerMode = 'stopwatch' | 'pomodoro';

export type PomodoroPresetId = 'classic' | 'deep' | 'ultradian' | 'custom';

export type FocusPhase = 'focus' | 'overtime';

export interface PomodoroConfig {
  preset: PomodoroPresetId;
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsBeforeLong: number;
  autoStartBreak: boolean;
  flowOvertimeEnabled: boolean;
}

export type BreakKind = 'short' | 'long' | 'flow';

export interface BreakState {
  status: TimerStatus;
  kind: BreakKind;
  targetSeconds: number;
  startedAtEpochMs: number | null;
  accumulatedSeconds: number;
  dateKey: string;
}

export interface DailyBreakStats {
  totalSeconds: number;
  breakCount: number;
  focusBlocksCompleted: number;
  updatedAt: string;
}

export interface MicroBreakSettings {
  enabled: boolean;
  intervalMinutes: number;
  durationSeconds: number;
}

export type MicroBreakPromptPhase = 'none' | 'heads-up' | 'ready' | 'resting';

export interface MicroBreakRuntime {
  activeRunningMs: number;
  pausedOrIdleSinceEpochMs: number | null;
  promptPhase: MicroBreakPromptPhase;
  promptOpenedAtEpochMs: number | null;
  restStartedAtEpochMs: number | null;
  postponeUntilEpochMs: number | null;
  cueIndex: number;
}

export interface ActiveTimerState {
  status: TimerStatus;
  sessionId: string | null;
  lectureName: string;
  subject: string;
  chapter?: string | null;
  note: string;
  videoDurationSeconds?: number | null;
  startedAtEpochMs: number | null;
  sessionStartedAtIso: string | null;
  accumulatedMs: number;
  subtractedMs: number;
  subtractedSeconds?: number;
  itemType?: SessionItemType | null;
  notesDone?: boolean | null;
  version: number;
  updatedAtEpochMs: number;
  updatedByDeviceId: string;
}

export interface SessionUpdatePatch {
  name?: string;
  subject?: string;
  chapter?: string | null;
  note?: string;
  totalMs?: number;
  rawMs?: number;
  subtractedMs?: number;
  subtractedSeconds?: number;
  videoDurationSeconds?: number | null;
  itemType?: SessionItemType | null;
  notesDone?: boolean | null;
}

export interface UndoSnapshot {
  id: string;
  kind: 'discard' | 'save';
  title: string;
  subject: string;
  chapter?: string | null;
  elapsedSeconds: number;
  videoDurationSeconds?: number | null;
  subtractedSeconds: number;
  subtractedMs?: number;
  rawMs?: number;
  itemType?: SessionItemType | null;
  notesDone?: boolean | null;
  notes: string;
  startedAt: string | null;
  savedSessionId?: string | null;
  createdAt: number;
}

/**
 * Returns local calendar date as YYYY-MM-DD without UTC conversion,
 * keeping late-night study sessions on the correct local calendar day.
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
