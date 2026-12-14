import type {
  MicroBreakRuntime,
  MicroBreakSettings,
} from '../types/study';

export const MICRO_BREAK_INTERVAL_OPTIONS = [20, 25, 30, 45] as const;
export const MICRO_BREAK_DURATION_OPTIONS = [20, 30, 60] as const;

export const MICRO_BREAK_HEADS_UP_MS = 15_000;
export const MICRO_BREAK_AUTO_DISMISS_MS = 25_000;
export const MICRO_BREAK_IDLE_RESET_MS = 2 * 60_000; // 2 minutes paused/idle resets accumulator

export const MICRO_BREAK_CUES: readonly string[] = [
  '20-20-20 rule — gaze at something 20 ft away',
  'Roll shoulders back & unclench your jaw',
  'Stand, stretch your spine & sip water',
] as const;

export function resolveMicroBreakSettings(
  settings: Record<string, string>,
): MicroBreakSettings {
  const intervalRaw = Number(settings.micro_break_interval_minutes);
  const durationRaw = Number(settings.micro_break_duration_seconds);

  const intervalMinutes = MICRO_BREAK_INTERVAL_OPTIONS.includes(
    intervalRaw as (typeof MICRO_BREAK_INTERVAL_OPTIONS)[number],
  )
    ? intervalRaw
    : 20;

  const durationSeconds = MICRO_BREAK_DURATION_OPTIONS.includes(
    durationRaw as (typeof MICRO_BREAK_DURATION_OPTIONS)[number],
  )
    ? durationRaw
    : 20;

  return {
    enabled: settings.micro_break_enabled === 'true',
    intervalMinutes,
    durationSeconds,
  };
}

export function createInitialMicroBreakRuntime(): MicroBreakRuntime {
  return {
    activeRunningMs: 0,
    pausedOrIdleSinceEpochMs: null,
    promptPhase: 'none',
    promptOpenedAtEpochMs: null,
    restStartedAtEpochMs: null,
    postponeUntilEpochMs: null,
    cueIndex: 0,
  };
}

export interface MicroBreakTickInput {
  nowMs: number;
  deltaMs: number;
  settings: MicroBreakSettings;
  isFocusRunning: boolean;
  isOnBreak: boolean;
}

/**
 * Advances Guided Micro-Break state deterministically:
 * - Only increments active focus clock while focus timer is actively running & not on break.
 * - Resets accumulator cleanly on taking a break or staying idle/paused >= 2 minutes.
 */
export function advanceMicroBreakRuntime(
  prev: MicroBreakRuntime,
  input: MicroBreakTickInput,
): MicroBreakRuntime {
  const { nowMs, deltaMs, settings, isFocusRunning, isOnBreak } = input;

  if (!settings.enabled) {
    if (
      prev.activeRunningMs === 0 &&
      prev.promptPhase === 'none' &&
      prev.pausedOrIdleSinceEpochMs === null
    ) {
      return prev;
    }
    return createInitialMicroBreakRuntime();
  }

  // If currently counting down an active 20s-60s micro-break rest, let timer tick until completion
  if (prev.promptPhase === 'resting') {
    const started = prev.restStartedAtEpochMs ?? nowMs;
    const targetMs = settings.durationSeconds * 1000;
    if (nowMs - started >= targetMs) {
      return {
        ...prev,
        activeRunningMs: 0,
        promptPhase: 'none',
        promptOpenedAtEpochMs: null,
        restStartedAtEpochMs: null,
        postponeUntilEpochMs: null,
        cueIndex: (prev.cueIndex + 1) % MICRO_BREAK_CUES.length,
      };
    }
    return prev;
  }

  // Taking a real Pomodoro/Flow break resets the micro-break accumulator completely
  if (isOnBreak) {
    if (
      prev.activeRunningMs === 0 &&
      prev.promptPhase === 'none' &&
      prev.postponeUntilEpochMs === null
    ) {
      return prev;
    }
    return {
      ...prev,
      activeRunningMs: 0,
      pausedOrIdleSinceEpochMs: null,
      promptPhase: 'none',
      promptOpenedAtEpochMs: null,
      restStartedAtEpochMs: null,
      postponeUntilEpochMs: null,
    };
  }

  if (!isFocusRunning) {
    // Track how long user has been paused/idle; reset accumulator if >= 2 minutes
    const pausedSince = prev.pausedOrIdleSinceEpochMs ?? nowMs;
    if (nowMs - pausedSince >= MICRO_BREAK_IDLE_RESET_MS) {
      if (
        prev.activeRunningMs === 0 &&
        prev.promptPhase === 'none' &&
        prev.pausedOrIdleSinceEpochMs === pausedSince
      ) {
        return prev;
      }
      return {
        ...prev,
        activeRunningMs: 0,
        pausedOrIdleSinceEpochMs: pausedSince,
        promptPhase: 'none',
        promptOpenedAtEpochMs: null,
        postponeUntilEpochMs: null,
      };
    }
    if (prev.pausedOrIdleSinceEpochMs === pausedSince && prev.promptPhase === 'none') {
      return prev;
    }
    return {
      ...prev,
      pausedOrIdleSinceEpochMs: pausedSince,
      // Dismiss any waiting prompt quietly when user pauses
      promptPhase: 'none',
      promptOpenedAtEpochMs: null,
    };
  }

  // Focus timer is actively running!
  // Auto-dismiss overdue unacted 'ready' prompt after 25s
  if (prev.promptPhase === 'ready') {
    const opened = prev.promptOpenedAtEpochMs ?? nowMs;
    if (nowMs - opened >= MICRO_BREAK_AUTO_DISMISS_MS) {
      return {
        ...prev,
        activeRunningMs: 0,
        pausedOrIdleSinceEpochMs: null,
        promptPhase: 'none',
        promptOpenedAtEpochMs: null,
        postponeUntilEpochMs: null,
        cueIndex: (prev.cueIndex + 1) % MICRO_BREAK_CUES.length,
      };
    }
    return prev.pausedOrIdleSinceEpochMs === null
      ? prev
      : {
          ...prev,
          pausedOrIdleSinceEpochMs: null,
        };
  }

  // Check if postponed (+5m) is active
  if (prev.postponeUntilEpochMs !== null) {
    if (nowMs < prev.postponeUntilEpochMs) {
      const remainingToPostpone = prev.postponeUntilEpochMs - nowMs;
      const shouldHeadsUp = remainingToPostpone <= MICRO_BREAK_HEADS_UP_MS;
      const nextPhase = shouldHeadsUp ? 'heads-up' : 'none';
      if (prev.pausedOrIdleSinceEpochMs === null && prev.promptPhase === nextPhase) {
        return prev;
      }
      return {
        ...prev,
        pausedOrIdleSinceEpochMs: null,
        promptPhase: nextPhase,
      };
    }
    // Postpone window reached -> show ready prompt immediately
    return {
      ...prev,
      pausedOrIdleSinceEpochMs: null,
      postponeUntilEpochMs: null,
      promptPhase: 'ready',
      promptOpenedAtEpochMs: nowMs,
    };
  }

  const safeDelta = Math.max(0, Math.min(deltaMs, 10_000));
  const nextActiveMs = prev.activeRunningMs + safeDelta;
  const intervalMs = settings.intervalMinutes * 60_000;

  if (nextActiveMs >= intervalMs) {
    return {
      ...prev,
      activeRunningMs: nextActiveMs,
      pausedOrIdleSinceEpochMs: null,
      promptPhase: 'ready',
      promptOpenedAtEpochMs: nowMs,
    };
  }

  if (nextActiveMs >= Math.max(0, intervalMs - MICRO_BREAK_HEADS_UP_MS)) {
    return {
      ...prev,
      activeRunningMs: nextActiveMs,
      pausedOrIdleSinceEpochMs: null,
      promptPhase: 'heads-up',
    };
  }

  return {
    ...prev,
    activeRunningMs: nextActiveMs,
    pausedOrIdleSinceEpochMs: null,
    promptPhase: 'none',
  };
}
