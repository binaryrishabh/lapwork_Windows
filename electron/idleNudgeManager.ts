import { powerMonitor } from "electron";
import type { IdleNudgeSurfaceTarget } from "./idleNudgeMath";
import {
  ActiveIdleNudgeTracker,
  DEFAULT_IDLE_NUDGE_CONFIG,
  IdleNudgeStateMachine,
  MAX_SNOOZE_MINUTES,
  type IdleNudgeConfig,
  type IdleNudgeDismissReason,
} from "./idleNudgeState";

export interface IdleNudgePayload {
  active: boolean;
  durationMs: number;
  idleMinutes: number;
  target?: IdleNudgeSurfaceTarget;
  activatedAtMs?: number;
  theme?: "light" | "dark";
}

export interface IdleNudgeHost {
  getTimerStatus: () => "idle" | "running" | "paused";
  isMainWindowFocused: () => boolean;
  isCursorOverMiniWindow: () => boolean;
  isCursorOverStandaloneNudge: () => boolean;
  showNudgeSurface: (
    payload: IdleNudgePayload,
  ) => Promise<IdleNudgeSurfaceTarget>;
  hideStandaloneNudgeWindow: () => void;
  sendNudgePayload: (payload: IdleNudgePayload) => void;
}

const TICK_INTERVAL_MS = 10_000;
const ACTIVITY_POLL_MS = 400;

export class IdleNudgeManager {
  private machine = new IdleNudgeStateMachine(DEFAULT_IDLE_NUDGE_CONFIG);
  private activeTracker = new ActiveIdleNudgeTracker();
  private tickTimer: NodeJS.Timeout | null = null;
  private activityPollTimer: NodeJS.Timeout | null = null;
  private lastTickMs = Date.now();
  private nudgeActive = false;
  private interactionPaused = false;
  private breakActive = false;
  private activeTarget: IdleNudgeSurfaceTarget = "standalone";
  private lastPayload: IdleNudgePayload = {
    active: false,
    durationMs: 0,
    idleMinutes: 0,
  };
  private host: IdleNudgeHost;

  constructor(host: IdleNudgeHost) {
    this.host = host;
  }

  configure(partial: Partial<IdleNudgeConfig>): IdleNudgeConfig {
    const next = this.machine.updateConfig(partial);
    if (!next.enabled && this.nudgeActive) {
      this.dismiss("acknowledged");
    }
    return next;
  }

  getStatus(): {
    config: IdleNudgeConfig;
    snoozedUntilMs: number;
    nudgeActive: boolean;
  } {
    return {
      config: this.machine.getConfig(),
      snoozedUntilMs: this.machine.getSnoozedUntilMs(),
      nudgeActive: this.nudgeActive,
    };
  }

  getDetailedStatus() {
    let systemIdleSeconds = 0;
    try {
      systemIdleSeconds = powerMonitor.getSystemIdleTime();
    } catch {
      systemIdleSeconds = 0;
    }
    const nowMs = Date.now();
    const diag = this.machine.getDiagnostics({
      timerStatus: this.host.getTimerStatus(),
      systemIdleSeconds,
      isMainWindowFocused: this.host.isMainWindowFocused(),
      isOnBreak: this.breakActive,
      nowMs,
    });
    const isQuickRepeat = this.machine.isQuickRepeatPending();
    const nextTriggerAtMs =
      diag.nextNudgeInSeconds !== null
        ? nowMs + diag.nextNudgeInSeconds * 1000
        : null;
    return {
      ...diag,
      isQuickRepeat,
      nextTriggerAtMs,
      nudgeActive: this.nudgeActive,
    };
  }

  isNudgeActive(): boolean {
    return this.nudgeActive;
  }

  getActiveTarget(): IdleNudgeSurfaceTarget {
    return this.activeTarget;
  }

  getCurrentPayload(): IdleNudgePayload {
    return this.lastPayload;
  }

  start(): void {
    this.stop();
    this.lastTickMs = Date.now();
    this.tickTimer = setInterval(() => {
      void this.onTick();
    }, TICK_INTERVAL_MS);
  }

  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.clearNudgeTimers();
    this.activeTracker.deactivate();
    this.interactionPaused = false;
    this.nudgeActive = false;
    this.lastPayload = { active: false, durationMs: 0, idleMinutes: 0 };
  }

  private clearActiveNudgeState(): void {
    this.clearNudgeTimers();
    this.activeTracker.deactivate();
    this.interactionPaused = false;
    this.nudgeActive = false;
    this.lastPayload = { active: false, durationMs: 0, idleMinutes: 0 };
    this.host.sendNudgePayload(this.lastPayload);
    this.host.hideStandaloneNudgeWindow();
  }

  onBreakStateChanged(active: boolean): void {
    this.breakActive = Boolean(active);
    if (this.breakActive && this.nudgeActive) {
      this.clearActiveNudgeState();
    }
  }

  onTimerStatusChanged(status: "idle" | "running" | "paused"): void {
    if (status === "running") {
      this.machine.onTimerStarted();
      if (this.nudgeActive) {
        this.clearActiveNudgeState();
      }
    }
  }

  private clearNudgeTimers(): void {
    if (this.activityPollTimer) {
      clearInterval(this.activityPollTimer);
      this.activityPollTimer = null;
    }
  }

  private isPointerOverActiveSurface(): boolean {
    if (this.activeTarget === "mini") {
      return this.host.isCursorOverMiniWindow();
    }
    return this.host.isCursorOverStandaloneNudge();
  }

  private scheduleActiveDismissWatchers(): void {
    this.clearNudgeTimers();
    if (!this.nudgeActive || this.interactionPaused) return;

    this.activityPollTimer = setInterval(() => {
      if (!this.nudgeActive || this.interactionPaused) return;

      let systemIdleSeconds = 999;
      try {
        systemIdleSeconds = powerMonitor.getSystemIdleTime();
      } catch {
        systemIdleSeconds = 999;
      }

      if (
        this.activeTracker.evaluateOutsideActivity({
          nowMs: Date.now(),
          systemIdleSeconds,
          isPointerOverNudge: this.isPointerOverActiveSurface(),
          interactionPaused: this.interactionPaused,
        })
      ) {
        this.dismiss("ignored");
      }
    }, ACTIVITY_POLL_MS);
  }

  private async triggerBlink(idleMinutes: number): Promise<void> {
    this.clearNudgeTimers();
    this.interactionPaused = false;
    this.nudgeActive = true;

    const initialPayload: IdleNudgePayload = {
      active: true,
      durationMs: 0,
      idleMinutes,
    };

    const target = await this.host.showNudgeSurface(initialPayload);
    if (!this.nudgeActive) return;

    const shownAtMs = Date.now();
    this.activeTarget = target;
    this.activeTracker.activate(shownAtMs);
    this.lastPayload = {
      active: true,
      durationMs: 0,
      idleMinutes,
      target,
      activatedAtMs: shownAtMs,
    };
    this.host.sendNudgePayload(this.lastPayload);

    if (this.nudgeActive && !this.interactionPaused) {
      this.scheduleActiveDismissWatchers();
    }
  }

  /**
   * Moves an already-active nudge cleanly between Standalone and Mini when the user
   * manually enters or exits Mini-Window mode while the nudge is displayed.
   */
  async handoffActiveSurface(): Promise<void> {
    if (!this.nudgeActive) return;
    const idleMinutes = this.lastPayload.idleMinutes;
    const target = await this.host.showNudgeSurface({
      active: true,
      durationMs: 0,
      idleMinutes,
    });
    if (!this.nudgeActive) return;

    this.activeTarget = target;
    const nowMs = Date.now();
    this.activeTracker.refreshGrace(nowMs);
    this.lastPayload = {
      active: true,
      durationMs: 0,
      idleMinutes,
      target,
      activatedAtMs: this.lastPayload.activatedAtMs ?? nowMs,
    };
    this.host.sendNudgePayload(this.lastPayload);
    if (!this.interactionPaused) {
      this.scheduleActiveDismissWatchers();
    }
  }

  setInteracting(interacting: boolean): void {
    const flag = Boolean(interacting);
    this.interactionPaused = flag;
    if (flag) {
      this.clearNudgeTimers();
      return;
    }
    if (this.nudgeActive) {
      this.activeTracker.refreshGrace(Date.now());
      this.scheduleActiveDismissWatchers();
    }
  }

  async testBlinkNow(): Promise<void> {
    const mins = Math.max(1, this.machine.getConfig().firstMinutes);
    await this.triggerBlink(mins);
  }

  dismiss(reason: IdleNudgeDismissReason = "acknowledged"): void {
    this.machine.onDismiss(reason);
    this.clearActiveNudgeState();
  }

  snooze(minutes: number = 60): { snoozedUntilMs: number } {
    const clampedMinutes = Math.min(
      MAX_SNOOZE_MINUTES,
      Math.max(1, Math.round(Number.isFinite(minutes) ? minutes : 60)),
    );
    const snoozedUntilMs = this.machine.snooze(
      clampedMinutes * 60_000,
      Date.now(),
    );
    this.clearActiveNudgeState();
    return { snoozedUntilMs };
  }

  clearSnooze(): { snoozedUntilMs: number } {
    this.machine.clearSnooze();
    return { snoozedUntilMs: 0 };
  }

  private async onTick(): Promise<void> {
    const nowMs = Date.now();
    const deltaMs = Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;

    // While a nudge is already visible & blinking persistently, do not stack or reset it.
    if (this.nudgeActive) {
      return;
    }

    let systemIdleSeconds = 0;
    try {
      systemIdleSeconds = powerMonitor.getSystemIdleTime();
    } catch {
      systemIdleSeconds = 0;
    }

    const res = this.machine.tick({
      nowMs,
      deltaMs,
      timerStatus: this.host.getTimerStatus(),
      systemIdleSeconds,
      isMainWindowFocused: this.host.isMainWindowFocused(),
      isOnBreak: this.breakActive,
    });

    if (res.shouldNudge) {
      await this.triggerBlink(res.idleMinutes);
    }
  }
}
