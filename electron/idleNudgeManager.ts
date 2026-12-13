import { powerMonitor } from "electron";
import {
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
}

export interface IdleNudgeHost {
  getTimerStatus: () => "idle" | "running" | "paused";
  isMainWindowFocused: () => boolean;
  isCursorOverMiniWindow: () => boolean;
  showNudgeMiniWindow: (payload: IdleNudgePayload) => Promise<void>;
  hideNudgeMiniWindow: () => void;
  sendNudgePayload: (payload: IdleNudgePayload) => void;
}

const TICK_INTERVAL_MS = 10_000;
const BLINK_DURATION_MS = 10_000;
const ACTIVITY_GRACE_MS = 2_500;
const ACTIVITY_POLL_MS = 400;

export class IdleNudgeManager {
  private machine = new IdleNudgeStateMachine(DEFAULT_IDLE_NUDGE_CONFIG);
  private tickTimer: NodeJS.Timeout | null = null;
  private autoHideTimer: NodeJS.Timeout | null = null;
  private activityPollTimer: NodeJS.Timeout | null = null;
  private lastTickMs = Date.now();
  private triggeredAtMs = 0;
  private nudgeActive = false;
  private interactionPaused = false;
  private openedByNudge = false;
  private breakActive = false;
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
    const diag = this.machine.getDiagnostics({
      timerStatus: this.host.getTimerStatus(),
      systemIdleSeconds,
      isMainWindowFocused: this.host.isMainWindowFocused(),
      isOnBreak: this.breakActive,
      nowMs: Date.now(),
    });
    return {
      ...diag,
      nudgeActive: this.nudgeActive,
    };
  }

  isOpenedByNudge(): boolean {
    return this.openedByNudge;
  }

  markOpenedByNudge(flag: boolean): void {
    this.openedByNudge = flag;
  }

  isNudgeActive(): boolean {
    return this.nudgeActive;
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
    this.interactionPaused = false;
    this.nudgeActive = false;
    this.openedByNudge = false;
  }

  onBreakStateChanged(active: boolean): void {
    this.breakActive = Boolean(active);
    if (this.breakActive && this.nudgeActive) {
      this.clearNudgeTimers();
      this.interactionPaused = false;
      this.nudgeActive = false;
      this.host.sendNudgePayload({
        active: false,
        durationMs: 0,
        idleMinutes: 0,
      });
      if (this.openedByNudge) {
        this.openedByNudge = false;
        this.host.hideNudgeMiniWindow();
      }
    }
  }

  onTimerStatusChanged(status: "idle" | "running" | "paused"): void {
    if (status === "running") {
      this.machine.onTimerStarted();
      if (this.nudgeActive) {
        this.clearNudgeTimers();
        this.interactionPaused = false;
        this.nudgeActive = false;
        this.host.sendNudgePayload({
          active: false,
          durationMs: 0,
          idleMinutes: 0,
        });
        if (this.openedByNudge) {
          this.openedByNudge = false;
          this.host.hideNudgeMiniWindow();
        }
      }
    }
  }

  private clearNudgeTimers(): void {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
    if (this.activityPollTimer) {
      clearInterval(this.activityPollTimer);
      this.activityPollTimer = null;
    }
  }

  private scheduleActiveDismissWatchers(): void {
    this.clearNudgeTimers();
    if (!this.nudgeActive || this.interactionPaused) return;

    this.autoHideTimer = setTimeout(() => {
      this.autoHideTimer = null;
      if (!this.nudgeActive || this.interactionPaused) return;
      this.clearNudgeTimers();
      this.nudgeActive = false;
      this.host.sendNudgePayload({
        active: false,
        durationMs: 0,
        idleMinutes: 0,
      });
      if (this.openedByNudge) {
        this.openedByNudge = false;
        this.host.hideNudgeMiniWindow();
      }
    }, BLINK_DURATION_MS);

    this.activityPollTimer = setInterval(() => {
      if (!this.nudgeActive || this.interactionPaused) return;
      if (Date.now() - this.triggeredAtMs < ACTIVITY_GRACE_MS) return;

      let systemIdleSec = 999;
      try {
        systemIdleSec = powerMonitor.getSystemIdleTime();
      } catch {
        systemIdleSec = 999;
      }

      if (systemIdleSec === 0 && !this.host.isCursorOverMiniWindow()) {
        this.dismiss("ignored");
      }
    }, ACTIVITY_POLL_MS);
  }

  private async triggerBlink(idleMinutes: number): Promise<void> {
    this.clearNudgeTimers();
    this.interactionPaused = false;
    this.nudgeActive = true;
    this.triggeredAtMs = Date.now();
    const payload: IdleNudgePayload = {
      active: true,
      durationMs: BLINK_DURATION_MS,
      idleMinutes,
    };

    await this.host.showNudgeMiniWindow(payload);
    if (this.nudgeActive && !this.interactionPaused) {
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
      this.triggeredAtMs = Date.now();
      this.scheduleActiveDismissWatchers();
    }
  }

  async testBlinkNow(): Promise<void> {
    const mins = Math.max(1, this.machine.getConfig().firstMinutes);
    await this.triggerBlink(mins);
  }

  dismiss(reason: IdleNudgeDismissReason = "acknowledged"): void {
    this.clearNudgeTimers();
    this.interactionPaused = false;
    this.nudgeActive = false;
    this.machine.onDismiss(reason);
    this.host.sendNudgePayload({
      active: false,
      durationMs: 0,
      idleMinutes: 0,
    });
    if (this.openedByNudge) {
      this.openedByNudge = false;
      this.host.hideNudgeMiniWindow();
    }
  }

  snooze(minutes: number = 60): { snoozedUntilMs: number } {
    const clampedMinutes = Math.min(
      MAX_SNOOZE_MINUTES,
      Math.max(1, Math.round(Number.isFinite(minutes) ? minutes : 60)),
    );
    this.clearNudgeTimers();
    this.interactionPaused = false;
    this.nudgeActive = false;
    const snoozedUntilMs = this.machine.snooze(
      clampedMinutes * 60_000,
      Date.now(),
    );
    this.host.sendNudgePayload({
      active: false,
      durationMs: 0,
      idleMinutes: 0,
    });
    if (this.openedByNudge) {
      this.openedByNudge = false;
      this.host.hideNudgeMiniWindow();
    }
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
