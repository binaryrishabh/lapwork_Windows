export interface IdleNudgeConfig {
  enabled: boolean;
  firstMinutes: number;
  repeatMinutes: number;
}

export interface IdleNudgeTickInput {
  nowMs: number;
  deltaMs: number;
  timerStatus: "idle" | "running" | "paused";
  systemIdleSeconds: number;
  isMainWindowFocused: boolean;
  isOnBreak?: boolean;
}

export interface IdleNudgeTickResult {
  shouldNudge: boolean;
  idleMinutes: number;
  snoozed: boolean;
}

export interface IdleNudgeDiagnostics {
  enabled: boolean;
  firstMinutes: number;
  repeatMinutes: number;
  timerStatus: "idle" | "running" | "paused";
  activeSecondsAccumulated: number;
  nextNudgeInSeconds: number | null;
  snoozedUntilMs: number;
  isSuppressedByFocus: boolean;
  isSuppressedByAway: boolean;
  isSuppressedByBreak: boolean;
}

export const DEFAULT_IDLE_NUDGE_CONFIG: IdleNudgeConfig = {
  enabled: true,
  firstMinutes: 5,
  repeatMinutes: 10,
};

export const IGNORED_REPEAT_MINUTES = 3;
export const MAX_SNOOZE_MINUTES = 120;
export const IDLE_NUDGE_ACTIVITY_GRACE_MS = 3_000;
export type IdleNudgeDismissReason = "acknowledged" | "ignored";

export interface ActiveIdleNudgePollInput {
  nowMs: number;
  systemIdleSeconds: number;
  isPointerOverNudge: boolean;
  interactionPaused: boolean;
}

/**
 * Tracks whether an already-visible persistent Idle Blink Nudge should be
 * treated as ignored due to genuine outside user activity after the post-render
 * 3000ms grace window. Case A (no interaction) keeps the nudge visible forever.
 */
export class ActiveIdleNudgeTracker {
  private active = false;
  private surfaceShownAtMs = 0;

  activate(nowMs: number): void {
    this.active = true;
    this.surfaceShownAtMs = nowMs;
  }

  deactivate(): void {
    this.active = false;
    this.surfaceShownAtMs = 0;
  }

  refreshGrace(nowMs: number): void {
    if (this.active) {
      this.surfaceShownAtMs = nowMs;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getSurfaceShownAtMs(): number {
    return this.surfaceShownAtMs;
  }

  evaluateOutsideActivity(input: ActiveIdleNudgePollInput): boolean {
    if (!this.active) return false;
    if (input.interactionPaused || input.isPointerOverNudge) return false;
    if (input.nowMs - this.surfaceShownAtMs < IDLE_NUDGE_ACTIVITY_GRACE_MS) {
      return false;
    }
    return input.systemIdleSeconds === 0;
  }
}

export function sanitizeIdleNudgeConfig(
  partial: Partial<IdleNudgeConfig>,
  current: IdleNudgeConfig = DEFAULT_IDLE_NUDGE_CONFIG,
): IdleNudgeConfig {
  const firstRaw = Number(partial.firstMinutes ?? current.firstMinutes);
  const repeatRaw = Number(partial.repeatMinutes ?? current.repeatMinutes);
  const validRepeat =
    repeatRaw === 5 ||
    repeatRaw === 10 ||
    repeatRaw === 15 ||
    repeatRaw === 20 ||
    repeatRaw === 30;
  return {
    enabled:
      partial.enabled !== undefined ? Boolean(partial.enabled) : current.enabled,
    firstMinutes:
      Number.isFinite(firstRaw) && firstRaw >= 1 && firstRaw <= 60
        ? Math.round(firstRaw)
        : current.firstMinutes,
    repeatMinutes: validRepeat ? repeatRaw : current.repeatMinutes,
  };
}

export class IdleNudgeStateMachine {
  private config: IdleNudgeConfig;
  private accumulatedActiveIdleMs = 0;
  private hasNudgedSinceLastStop = false;
  private useIgnoredFollowUp = false;
  private snoozedUntilMs = 0;

  constructor(initialConfig?: Partial<IdleNudgeConfig>) {
    this.config = sanitizeIdleNudgeConfig(
      initialConfig ?? {},
      DEFAULT_IDLE_NUDGE_CONFIG,
    );
  }

  private getCurrentThresholdMinutes(): number {
    if (!this.hasNudgedSinceLastStop) {
      return this.config.firstMinutes;
    }
    return this.useIgnoredFollowUp
      ? IGNORED_REPEAT_MINUTES
      : this.config.repeatMinutes;
  }

  getConfig(): IdleNudgeConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<IdleNudgeConfig>): IdleNudgeConfig {
    this.config = sanitizeIdleNudgeConfig(partial, this.config);
    return this.getConfig();
  }

  getSnoozedUntilMs(): number {
    return this.snoozedUntilMs;
  }

  getAccumulatedMs(): number {
    return this.accumulatedActiveIdleMs;
  }

  isQuickRepeatPending(): boolean {
    return this.hasNudgedSinceLastStop && this.useIgnoredFollowUp;
  }

  getDiagnostics(input: {
    timerStatus: "idle" | "running" | "paused";
    systemIdleSeconds: number;
    isMainWindowFocused: boolean;
    isOnBreak?: boolean;
    nowMs?: number;
  }): IdleNudgeDiagnostics {
    const nowMs = input.nowMs ?? Date.now();
    const snoozed = nowMs < this.snoozedUntilMs;
    const isSuppressedByFocus = Boolean(input.isMainWindowFocused);
    const isSuppressedByAway = input.systemIdleSeconds >= 60;
    const isSuppressedByBreak = Boolean(input.isOnBreak);
    const thresholdMinutes = this.getCurrentThresholdMinutes();
    const thresholdMs = thresholdMinutes * 60_000;
    const nextNudgeInSeconds =
      !this.config.enabled ||
      input.timerStatus === "running" ||
      isSuppressedByBreak ||
      snoozed
        ? null
        : Math.max(
            0,
            Math.ceil((thresholdMs - this.accumulatedActiveIdleMs) / 1000),
          );

    return {
      enabled: this.config.enabled,
      firstMinutes: this.config.firstMinutes,
      repeatMinutes: this.config.repeatMinutes,
      timerStatus: input.timerStatus,
      activeSecondsAccumulated: Math.floor(this.accumulatedActiveIdleMs / 1000),
      nextNudgeInSeconds,
      snoozedUntilMs: this.snoozedUntilMs,
      isSuppressedByFocus,
      isSuppressedByAway,
      isSuppressedByBreak,
    };
  }

  snooze(durationMs: number = 60 * 60_000, nowMs: number = Date.now()): number {
    const maxSnoozeMs = MAX_SNOOZE_MINUTES * 60_000;
    const clampedMs = Math.min(
      maxSnoozeMs,
      Math.max(
        60_000,
        Math.round(Number.isFinite(durationMs) ? durationMs : 60 * 60_000),
      ),
    );
    this.snoozedUntilMs = nowMs + clampedMs;
    this.accumulatedActiveIdleMs = 0;
    this.useIgnoredFollowUp = false;
    return this.snoozedUntilMs;
  }

  clearSnooze(): void {
    this.snoozedUntilMs = 0;
    this.accumulatedActiveIdleMs = 0;
    this.useIgnoredFollowUp = false;
  }

  onTimerStarted(): void {
    this.accumulatedActiveIdleMs = 0;
    this.hasNudgedSinceLastStop = false;
    this.useIgnoredFollowUp = false;
  }

  onDismiss(reason: IdleNudgeDismissReason = "acknowledged"): void {
    this.accumulatedActiveIdleMs = 0;
    this.hasNudgedSinceLastStop = true;
    this.useIgnoredFollowUp = reason === "ignored";
  }

  tick(input: IdleNudgeTickInput): IdleNudgeTickResult {
    if (input.timerStatus === "running") {
      this.onTimerStarted();
      return { shouldNudge: false, idleMinutes: 0, snoozed: false };
    }

    if (input.isOnBreak) {
      this.accumulatedActiveIdleMs = 0;
      return { shouldNudge: false, idleMinutes: 0, snoozed: false };
    }

    if (!this.config.enabled) {
      this.accumulatedActiveIdleMs = 0;
      return { shouldNudge: false, idleMinutes: 0, snoozed: false };
    }

    if (input.nowMs < this.snoozedUntilMs) {
      this.accumulatedActiveIdleMs = 0;
      return { shouldNudge: false, idleMinutes: 0, snoozed: true };
    }

    // Do not count or blink while user is stepped away from desk (>= 60s OS idle)
    if (input.systemIdleSeconds >= 60) {
      return {
        shouldNudge: false,
        idleMinutes: Math.floor(this.accumulatedActiveIdleMs / 60_000),
        snoozed: false,
      };
    }

    // Do not pop a redundant mini-window nudge when user is actively focused on main window
    if (input.isMainWindowFocused) {
      return {
        shouldNudge: false,
        idleMinutes: Math.floor(this.accumulatedActiveIdleMs / 60_000),
        snoozed: false,
      };
    }

    const safeDelta = Math.max(0, Math.min(input.deltaMs, 60_000));
    this.accumulatedActiveIdleMs += safeDelta;

    const thresholdMinutes = this.getCurrentThresholdMinutes();
    const thresholdMs = thresholdMinutes * 60_000;

    if (this.accumulatedActiveIdleMs >= thresholdMs) {
      const idleMinutes = Math.max(
        1,
        Math.round(this.accumulatedActiveIdleMs / 60_000),
      );
      this.accumulatedActiveIdleMs = 0;
      this.hasNudgedSinceLastStop = true;
      this.useIgnoredFollowUp = false;
      return {
        shouldNudge: true,
        idleMinutes,
        snoozed: false,
      };
    }

    return {
      shouldNudge: false,
      idleMinutes: Math.floor(this.accumulatedActiveIdleMs / 60_000),
      snoozed: false,
    };
  }
}
