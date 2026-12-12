import { powerMonitor } from "electron";
import {
  DEFAULT_IDLE_NUDGE_CONFIG,
  IdleNudgeStateMachine,
  type IdleNudgeConfig,
} from "./idleNudgeState";

export interface IdleNudgePayload {
  active: boolean;
  durationMs: number;
  idleMinutes: number;
}

export interface IdleNudgeHost {
  getTimerStatus: () => "idle" | "running" | "paused";
  isMainWindowFocused: () => boolean;
  showNudgeMiniWindow: (payload: IdleNudgePayload) => Promise<void>;
  hideNudgeMiniWindow: () => void;
  sendNudgePayload: (payload: IdleNudgePayload) => void;
}

const TICK_INTERVAL_MS = 10_000;
const BLINK_DURATION_MS = 10_000;

export class IdleNudgeManager {
  private machine = new IdleNudgeStateMachine(DEFAULT_IDLE_NUDGE_CONFIG);
  private tickTimer: NodeJS.Timeout | null = null;
  private autoHideTimer: NodeJS.Timeout | null = null;
  private lastTickMs = Date.now();
  private nudgeActive = false;
  private openedByNudge = false;
  private host: IdleNudgeHost;

  constructor(host: IdleNudgeHost) {
    this.host = host;
  }

  configure(partial: Partial<IdleNudgeConfig>): IdleNudgeConfig {
    const next = this.machine.updateConfig(partial);
    if (!next.enabled && this.nudgeActive) {
      this.dismiss();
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
    this.clearAutoHide();
    this.nudgeActive = false;
    this.openedByNudge = false;
  }

  onTimerStatusChanged(status: "idle" | "running" | "paused"): void {
    if (status === "running") {
      this.machine.onTimerStarted();
      if (this.nudgeActive) {
        this.clearAutoHide();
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

  private clearAutoHide(): void {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
  }

  private async triggerBlink(idleMinutes: number): Promise<void> {
    this.clearAutoHide();
    this.nudgeActive = true;
    const payload: IdleNudgePayload = {
      active: true,
      durationMs: BLINK_DURATION_MS,
      idleMinutes,
    };

    await this.host.showNudgeMiniWindow(payload);

    this.autoHideTimer = setTimeout(() => {
      this.autoHideTimer = null;
      if (!this.nudgeActive) return;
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
  }

  async testBlinkNow(): Promise<void> {
    const mins = Math.max(1, this.machine.getConfig().firstMinutes);
    await this.triggerBlink(mins);
  }

  dismiss(): void {
    this.clearAutoHide();
    this.nudgeActive = false;
    this.machine.onDismiss();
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
    this.clearAutoHide();
    this.nudgeActive = false;
    const snoozedUntilMs = this.machine.snooze(minutes * 60_000, Date.now());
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
    });

    if (res.shouldNudge) {
      await this.triggerBlink(res.idleMinutes);
    }
  }
}
