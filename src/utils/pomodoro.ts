import {
  getLocalDateKey,
  type BreakKind,
  type BreakState,
  type DailyBreakStats,
  type FocusPhase,
  type PomodoroConfig,
  type PomodoroPresetId,
  type TimerMode,
} from '../types/study';

export interface PomodoroPresetDefinition {
  id: Exclude<PomodoroPresetId, 'custom'>;
  label: string;
  shortDesc: string;
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsBeforeLong: number;
}

export const POMODORO_PRESETS: Record<
  Exclude<PomodoroPresetId, 'custom'>,
  PomodoroPresetDefinition
> = {
  classic: {
    id: 'classic',
    label: '25 / 5',
    shortDesc: 'Classic Kickstart',
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    roundsBeforeLong: 4,
  },
  deep: {
    id: 'deep',
    label: '50 / 10',
    shortDesc: 'Deep Study',
    focusMinutes: 50,
    shortBreakMinutes: 10,
    longBreakMinutes: 20,
    roundsBeforeLong: 3,
  },
  ultradian: {
    id: 'ultradian',
    label: '90 / 20',
    shortDesc: 'Ultradian Deep Work',
    focusMinutes: 90,
    shortBreakMinutes: 20,
    longBreakMinutes: 25,
    roundsBeforeLong: 2,
  },
};

export const POMODORO_PRESET_ORDER: ReadonlyArray<PomodoroPresetId> = [
  'classic',
  'deep',
  'ultradian',
  'custom',
];

export const POMODORO_LIMITS = {
  focusMin: 5,
  focusMax: 180,
  shortBreakMin: 1,
  shortBreakMax: 45,
  longBreakMin: 5,
  longBreakMax: 60,
  roundsMin: 1,
  roundsMax: 8,
} as const;

export const MIN_RECORDED_BREAK_SECONDS = 30;
export const FLOWMODORO_MIN_ELIGIBLE_SECONDS = 15 * 60; // 15 minutes

export function clampPomodoroValue(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function sanitizeTimerMode(raw?: string | null): TimerMode {
  return raw === 'pomodoro' ? 'pomodoro' : 'stopwatch';
}

export function sanitizePomodoroPreset(raw?: string | null): PomodoroPresetId {
  if (
    raw === 'classic' ||
    raw === 'deep' ||
    raw === 'ultradian' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'deep';
}

export function resolvePomodoroConfig(
  settings: Record<string, string>,
): { timerMode: TimerMode; config: PomodoroConfig } {
  const timerMode = sanitizeTimerMode(settings.timer_mode);
  const preset = sanitizePomodoroPreset(settings.pomodoro_preset);
  const autoStartBreak = settings.pomodoro_auto_start_break === 'true';
  const flowOvertimeEnabled = settings.pomodoro_flow_overtime !== 'false';

  if (preset !== 'custom') {
    const def = POMODORO_PRESETS[preset];
    return {
      timerMode,
      config: {
        preset,
        focusMinutes: def.focusMinutes,
        shortBreakMinutes: def.shortBreakMinutes,
        longBreakMinutes: def.longBreakMinutes,
        roundsBeforeLong: def.roundsBeforeLong,
        autoStartBreak,
        flowOvertimeEnabled,
      },
    };
  }

  return {
    timerMode,
    config: {
      preset: 'custom',
      focusMinutes: clampPomodoroValue(
        Number(settings.pomodoro_custom_focus),
        POMODORO_LIMITS.focusMin,
        POMODORO_LIMITS.focusMax,
        50,
      ),
      shortBreakMinutes: clampPomodoroValue(
        Number(settings.pomodoro_custom_short),
        POMODORO_LIMITS.shortBreakMin,
        POMODORO_LIMITS.shortBreakMax,
        10,
      ),
      longBreakMinutes: clampPomodoroValue(
        Number(settings.pomodoro_custom_long),
        POMODORO_LIMITS.longBreakMin,
        POMODORO_LIMITS.longBreakMax,
        20,
      ),
      roundsBeforeLong: clampPomodoroValue(
        Number(settings.pomodoro_custom_rounds),
        POMODORO_LIMITS.roundsMin,
        POMODORO_LIMITS.roundsMax,
        3,
      ),
      autoStartBreak,
      flowOvertimeEnabled,
    },
  };
}

/**
 * Flowmodoro earned break: roughly 1/5th of completed study time, clamped to 3..25 minutes.
 */
export function calculateFlowmodoroBreakMinutes(studySeconds: number): number {
  const safeSeconds = Math.max(0, Number.isFinite(studySeconds) ? studySeconds : 0);
  const studyMinutes = safeSeconds / 60;
  return Math.min(25, Math.max(3, Math.round(studyMinutes / 5)));
}

/**
 * Determines whether the next Pomodoro break is short or long based on completed rounds.
 */
export function getNextBreakSpec(
  config: PomodoroConfig,
  completedRoundsAfterSave: number,
): { kind: Extract<BreakKind, 'short' | 'long'>; minutes: number } {
  const rounds = Math.max(1, config.roundsBeforeLong);
  if (
    completedRoundsAfterSave > 0 &&
    completedRoundsAfterSave % rounds === 0
  ) {
    return {
      kind: 'long',
      minutes: clampPomodoroValue(
        config.longBreakMinutes,
        POMODORO_LIMITS.longBreakMin,
        POMODORO_LIMITS.longBreakMax,
        20,
      ),
    };
  }
  return {
    kind: 'short',
    minutes: clampPomodoroValue(
      config.shortBreakMinutes,
      POMODORO_LIMITS.shortBreakMin,
      POMODORO_LIMITS.shortBreakMax,
      10,
    ),
  };
}

export interface PomodoroDisplayComputed {
  phase: FocusPhase;
  targetMs: number;
  remainingMs: number;
  overtimeMs: number;
  displayMs: number;
  progressRatio: number;
}

export function computePomodoroDisplay(
  elapsedMs: number,
  targetMinutes: number,
  flowOvertimeEnabled: boolean,
): PomodoroDisplayComputed {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const targetMs = Math.max(60_000, Math.round(targetMinutes * 60_000));
  if (safeElapsed < targetMs) {
    const remainingMs = Math.max(0, targetMs - safeElapsed);
    return {
      phase: 'focus',
      targetMs,
      remainingMs,
      overtimeMs: 0,
      displayMs: remainingMs,
      progressRatio: Math.min(1, safeElapsed / targetMs),
    };
  }

  const rawOvertime = safeElapsed - targetMs;
  if (!flowOvertimeEnabled) {
    return {
      phase: 'focus',
      targetMs,
      remainingMs: 0,
      overtimeMs: 0,
      displayMs: 0,
      progressRatio: 1,
    };
  }

  return {
    phase: 'overtime',
    targetMs,
    remainingMs: 0,
    overtimeMs: rawOvertime,
    displayMs: rawOvertime,
    progressRatio: 1,
  };
}

export function createIdleBreakState(dateKey = getLocalDateKey()): BreakState {
  return {
    status: 'idle',
    kind: 'short',
    targetSeconds: 0,
    startedAtEpochMs: null,
    accumulatedSeconds: 0,
    dateKey,
  };
}

export function computeBreakElapsedSeconds(
  breakState: BreakState,
  nowMs = Date.now(),
): number {
  const base = Math.max(0, breakState.accumulatedSeconds || 0);
  if (
    breakState.status === 'running' &&
    typeof breakState.startedAtEpochMs === 'number'
  ) {
    const deltaSec = Math.max(0, (nowMs - breakState.startedAtEpochMs) / 1000);
    return Math.floor(base + deltaSec);
  }
  return Math.floor(base);
}

export function computeBreakRemainingSeconds(
  breakState: BreakState,
  nowMs = Date.now(),
): number {
  if (breakState.status === 'idle') return 0;
  const elapsed = computeBreakElapsedSeconds(breakState, nowMs);
  return Math.max(0, Math.round(breakState.targetSeconds) - elapsed);
}

export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseBreakLogByDate(
  raw?: string | null,
): Record<string, DailyBreakStats> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, DailyBreakStats> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') {
        continue;
      }
      const obj = v as Partial<DailyBreakStats>;
      clean[k] = {
        totalSeconds: Math.max(0, Math.round(Number(obj.totalSeconds) || 0)),
        breakCount: Math.max(0, Math.round(Number(obj.breakCount) || 0)),
        focusBlocksCompleted: Math.max(
          0,
          Math.round(Number(obj.focusBlocksCompleted) || 0),
        ),
        updatedAt:
          typeof obj.updatedAt === 'string'
            ? obj.updatedAt
            : new Date().toISOString(),
      };
    }
    return clean;
  } catch {
    return {};
  }
}

export function appendBreakStatsEntry(
  existing: Record<string, DailyBreakStats>,
  dateKey: string,
  deltaBreakSeconds: number,
  incrementBreakCount: boolean,
  incrementFocusBlocks = 0,
): Record<string, DailyBreakStats> {
  const prev = existing[dateKey] || {
    totalSeconds: 0,
    breakCount: 0,
    focusBlocksCompleted: 0,
    updatedAt: '',
  };
  const validBreakSec =
    deltaBreakSeconds >= MIN_RECORDED_BREAK_SECONDS
      ? Math.round(deltaBreakSeconds)
      : 0;
  const countInc = validBreakSec > 0 && incrementBreakCount ? 1 : 0;
  if (validBreakSec === 0 && incrementFocusBlocks <= 0) {
    return existing;
  }
  return {
    ...existing,
    [dateKey]: {
      totalSeconds: prev.totalSeconds + validBreakSec,
      breakCount: prev.breakCount + countInc,
      focusBlocksCompleted:
        prev.focusBlocksCompleted + Math.max(0, incrementFocusBlocks),
      updatedAt: new Date().toISOString(),
    },
  };
}
