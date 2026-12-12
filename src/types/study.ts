export interface GateSubject {
  code: string;
  label: string;
  accentToken: string;
}

export const GATE_SUBJECTS: readonly GateSubject[] = [
  { code: 'EM', label: 'Engg. Math', accentToken: 'subject-em' },
  { code: 'DM', label: 'Discrete Math', accentToken: 'subject-dm' },
  { code: 'GA', label: 'General Aptitude', accentToken: 'subject-ga' },
  { code: 'C', label: 'C Prog', accentToken: 'subject-c' },
  { code: 'DS', label: 'Data Structures', accentToken: 'subject-ds' },
  { code: 'Algo', label: 'Algorithms', accentToken: 'subject-algo' },
  { code: 'DL', label: 'Digital Logic', accentToken: 'subject-dl' },
  { code: 'COA', label: 'Comp. Org.', accentToken: 'subject-coa' },
  { code: 'OS', label: 'Operating Systems', accentToken: 'subject-os' },
  { code: 'DBMS', label: 'Databases', accentToken: 'subject-dbms' },
  { code: 'CN', label: 'Comp. Networks', accentToken: 'subject-cn' },
  { code: 'TOC', label: 'Theory of Comp.', accentToken: 'subject-toc' },
  { code: 'CD', label: 'Compiler Design', accentToken: 'subject-cd' },
  { code: 'Rev', label: 'Revision', accentToken: 'subject-rev' },
  { code: 'General', label: 'General', accentToken: 'subject-general' },
] as const;

export type SyncStatus = 'pending' | 'synced';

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

export interface StudySession {
  id: string;
  name: string;
  subject: string;
  date: string;
  startedAt: string;
  endedAt: string;
  rawMs: number;
  subtractedMs: number;
  totalMs: number;
  note: string;
  laps?: StudyLap[];
  distractions?: StudyDistraction[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  syncStatus: SyncStatus;
  deviceId: string;
}

export type TimerStatus = 'idle' | 'running' | 'paused';

export interface ActiveTimerState {
  status: TimerStatus;
  sessionId: string | null;
  lectureName: string;
  subject: string;
  note: string;
  startedAtEpochMs: number | null;
  sessionStartedAtIso: string | null;
  accumulatedMs: number;
  subtractedMs: number;
  version: number;
  updatedAtEpochMs: number;
  updatedByDeviceId: string;
}

export interface SessionUpdatePatch {
  name?: string;
  subject?: string;
  note?: string;
  totalMs?: number;
  rawMs?: number;
  subtractedMs?: number;
}

/**
 * Returns local calendar date as YYYY-MM-DD without UTC conversion,
 * keeping late-night IST study sessions on the correct local day.
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
