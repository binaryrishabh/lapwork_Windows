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
}

export const DEFAULT_IDLE_NUDGE_CONFIG: IdleNudgeConfig = {
  enabled: true,
  firstMinutes: 5,
  repeatMinutes: 10,
};

export function sanitizeIdleNudgeConfig(
  partial: Partial<IdleNudgeConfig>,
  current: IdleNudgeConfig = DEFAULT_IDLE_NUDGE_CONFIG,
): IdleNudgeConfig {
  const firstRaw = Number(partial.firstMinutes ?? current.firstMinutes);
  const repeatRaw = Number(partial.repeatMinutes ?? current.repeatMinutes);
  return {
    enabled:
      partial.enabled !== undefined ? Boolean(partial.enabled) : current.enabled,
    firstMinutes:
      Number.isFinite(firstRaw) && firstRaw >= 1 && firstRaw <= 60
        ? Math.round(firstRaw)
        : current.firstMinutes,
    repeatMinutes:
      repeatRaw === 5 || repeatRaw === 10 || repeatRaw === 15
        ? repeatRaw
        : current.repeatMinutes,
  };
}

export class IdleNudgeStateMachine {
  private config: IdleNudgeConfig;
  private accumulatedActiveIdleMs = 0;
  private hasNudgedSinceLastStop = false;
  private snoozedUntilMs = 0;

  constructor(initialConfig?: Partial<IdleNudgeConfig>) {
    this.config = sanitizeIdleNudgeConfig(
      initialConfig ?? {},
      DEFAULT_IDLE_NUDGE_CONFIG,
    );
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

  getDiagnostics(input: {
    timerStatus: "idle" | "running" | "paused";
    systemIdleSeconds: number;
    isMainWindowFocused: boolean;
    nowMs?: number;
  }): IdleNudgeDiagnostics {
    const nowMs = input.nowMs ?? Date.now();
    const snoozed = nowMs < this.snoozedUntilMs;
    const isSuppressedByFocus = Boolean(input.isMainWindowFocused);
    const isSuppressedByAway = input.systemIdleSeconds >= 60;
    const thresholdMinutes = this.hasNudgedSinceLastStop
      ? this.config.repeatMinutes
      : this.config.firstMinutes;
    const thresholdMs = thresholdMinutes * 60_000;
    const nextNudgeInSeconds =
      !this.config.enabled || input.timerStatus === "running" || snoozed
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
    };
  }

  snooze(durationMs: number = 60 * 60_000, nowMs: number = Date.now()): number {
    this.snoozedUntilMs = nowMs + Math.max(60_000, Math.round(durationMs));
    this.accumulatedActiveIdleMs = 0;
    return this.snoozedUntilMs;
  }

  clearSnooze(): void {
    this.snoozedUntilMs = 0;
    this.accumulatedActiveIdleMs = 0;
  }

  onTimerStarted(): void {
    this.accumulatedActiveIdleMs = 0;
    this.hasNudgedSinceLastStop = false;
  }

  onDismiss(): void {
    this.accumulatedActiveIdleMs = 0;
    this.hasNudgedSinceLastStop = true;
  }

  tick(input: IdleNudgeTickInput): IdleNudgeTickResult {
    if (input.timerStatus === "running") {
      this.onTimerStarted();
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

    const thresholdMinutes = this.hasNudgedSinceLastStop
      ? this.config.repeatMinutes
      : this.config.firstMinutes;
    const thresholdMs = thresholdMinutes * 60_000;

    if (this.accumulatedActiveIdleMs >= thresholdMs) {
      const idleMinutes = Math.max(
        1,
        Math.round(this.accumulatedActiveIdleMs / 60_000),
      );
      this.accumulatedActiveIdleMs = 0;
      this.hasNudgedSinceLastStop = true;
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
