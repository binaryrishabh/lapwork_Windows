import { describe, expect, test } from 'bun:test';
import { IdleNudgeStateMachine } from '../../../electron/idleNudgeState';

describe('Smart Idle Blink Nudge State Machine', () => {
  test('1. Nudges after 5m first active-idle wait, repeats every 10m, and respects running timer reset', () => {
    const sm = new IdleNudgeStateMachine({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
    });

    let now = 1_700_000_000_000;
    // Step 4m 50s in 10s increments while actively using PC (systemIdleSeconds = 5)
    for (let i = 0; i < 29; i++) {
      now += 10_000;
      const res = sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 5,
        isMainWindowFocused: false,
      });
      expect(res.shouldNudge).toBe(false);
    }

    // At 5m00s -> first nudge fires
    now += 10_000;
    const first = sm.tick({
      nowMs: now,
      deltaMs: 10_000,
      timerStatus: 'idle',
      systemIdleSeconds: 5,
      isMainWindowFocused: false,
    });
    expect(first).toEqual({
      shouldNudge: true,
      idleMinutes: 5,
      snoozed: false,
    });

    // Subsequent nudges require 10 minutes (59 x 10s = no nudge yet; 60th triggers)
    for (let i = 0; i < 59; i++) {
      now += 10_000;
      const res = sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'paused',
        systemIdleSeconds: 10,
        isMainWindowFocused: false,
      });
      expect(res.shouldNudge).toBe(false);
    }

    now += 10_000;
    const second = sm.tick({
      nowMs: now,
      deltaMs: 10_000,
      timerStatus: 'paused',
      systemIdleSeconds: 10,
      isMainWindowFocused: false,
    });
    expect(second).toEqual({
      shouldNudge: true,
      idleMinutes: 10,
      snoozed: false,
    });

    // Starting the timer resets accumulator AND resets wait back to firstMinutes (5m)
    now += 10_000;
    expect(
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'running',
        systemIdleSeconds: 0,
        isMainWindowFocused: false,
      }).shouldNudge,
    ).toBe(false);
    expect(sm.getAccumulatedMs()).toBe(0);

    // Pause again -> must nudge after 5m (not 10m)
    for (let i = 0; i < 29; i++) {
      now += 10_000;
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'paused',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
      });
    }
    now += 10_000;
    expect(
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'paused',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
      }),
    ).toEqual({
      shouldNudge: true,
      idleMinutes: 5,
      snoozed: false,
    });
  });

  test('2. Pauses accumulation when away from desk (>= 60s idle) or focused on main window, and honors Snooze 1h', () => {
    const sm = new IdleNudgeStateMachine({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
    });

    let now = 1_700_000_000_000;
    // Accumulate 3m
    for (let i = 0; i < 18; i++) {
      now += 10_000;
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 1,
        isMainWindowFocused: false,
      });
    }
    expect(sm.getAccumulatedMs()).toBe(180_000);

    // Away from desk (systemIdleSeconds >= 60) -> must freeze at 180s
    for (let i = 0; i < 30; i++) {
      now += 10_000;
      const away = sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 120,
        isMainWindowFocused: false,
      });
      expect(away.shouldNudge).toBe(false);
    }
    expect(sm.getAccumulatedMs()).toBe(180_000);

    // Main window focused -> must also suppress without triggering
    for (let i = 0; i < 20; i++) {
      now += 10_000;
      const focused = sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 1,
        isMainWindowFocused: true,
      });
      expect(focused.shouldNudge).toBe(false);
    }
    expect(sm.getAccumulatedMs()).toBe(180_000);

    // Snooze 1h suppresses everything during the 60m window
    sm.snooze(60 * 60_000, now);
    const duringSnooze = sm.tick({
      nowMs: now + 30 * 60_000,
      deltaMs: 10_000,
      timerStatus: 'idle',
      systemIdleSeconds: 2,
      isMainWindowFocused: false,
    });
    expect(duringSnooze).toEqual({
      shouldNudge: false,
      idleMinutes: 0,
      snoozed: true,
    });

    // After 60m snooze expires, accumulation resumes normally
    const afterSnooze = sm.tick({
      nowMs: now + 60 * 60_000 + 10_000,
      deltaMs: 10_000,
      timerStatus: 'idle',
      systemIdleSeconds: 2,
      isMainWindowFocused: false,
    });
    expect(afterSnooze.snoozed).toBe(false);
    expect(sm.getAccumulatedMs()).toBe(10_000);
  });

  test('3. Fires cleanly in BOTH idle and paused states when Lapwork is hidden/minimized/unfocused and reports live diagnostics', () => {
    const sm = new IdleNudgeStateMachine({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
    });

    let now = 1_700_000_000_000;
    // Paused timer while Lapwork is hidden in tray or behind another app (isMainWindowFocused=false)
    for (let i = 0; i < 15; i++) {
      now += 10_000;
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'paused',
        systemIdleSeconds: 4,
        isMainWindowFocused: false,
      });
    }

    const diagPaused = sm.getDiagnostics({
      timerStatus: 'paused',
      systemIdleSeconds: 4,
      isMainWindowFocused: false,
      nowMs: now,
    });
    expect(diagPaused).toEqual({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
      timerStatus: 'paused',
      activeSecondsAccumulated: 150,
      nextNudgeInSeconds: 150,
      snoozedUntilMs: 0,
      isSuppressedByFocus: false,
      isSuppressedByAway: false,
      isSuppressedByBreak: false,
    });

    // Remaining 2m30s in paused state triggers nudge
    for (let i = 0; i < 14; i++) {
      now += 10_000;
      expect(
        sm.tick({
          nowMs: now,
          deltaMs: 10_000,
          timerStatus: 'paused',
          systemIdleSeconds: 4,
          isMainWindowFocused: false,
        }).shouldNudge,
      ).toBe(false);
    }
    now += 10_000;
    expect(
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'paused',
        systemIdleSeconds: 4,
        isMainWindowFocused: false,
      }),
    ).toEqual({
      shouldNudge: true,
      idleMinutes: 5,
      snoozed: false,
    });

    // Running state suppresses countdown & clears nextNudgeInSeconds
    const diagRunning = sm.getDiagnostics({
      timerStatus: 'running',
      systemIdleSeconds: 2,
      isMainWindowFocused: false,
      nowMs: now,
    });
    expect(diagRunning.nextNudgeInSeconds).toBeNull();
  });

  test('4. Ignored dismiss schedules faster 3m follow-up vs acknowledged full repeatMinutes, and enforces strict 120m (2h) snooze cap', () => {
    const sm = new IdleNudgeStateMachine({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
    });

    let now = 1_700_000_000_000;
    // First 5m nudge fires
    for (let i = 0; i < 30; i++) {
      now += 10_000;
      sm.tick({
        nowMs: now,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
      });
    }

    // Dismiss as 'ignored' (user kept typing/clicking elsewhere after 2.5s grace) -> schedules 3m follow-up
    sm.onDismiss('ignored');
    expect(
      sm.getDiagnostics({
        timerStatus: 'idle',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
        nowMs: now,
      }).nextNudgeInSeconds,
    ).toBe(180);

    for (let i = 0; i < 17; i++) {
      now += 10_000;
      expect(
        sm.tick({
          nowMs: now,
          deltaMs: 10_000,
          timerStatus: 'idle',
          systemIdleSeconds: 2,
          isMainWindowFocused: false,
        }).shouldNudge,
      ).toBe(false);
    }
    now += 10_000;
    const quickFollowUp = sm.tick({
      nowMs: now,
      deltaMs: 10_000,
      timerStatus: 'idle',
      systemIdleSeconds: 2,
      isMainWindowFocused: false,
    });
    expect(quickFollowUp.shouldNudge).toBe(true);

    // Dismiss as 'acknowledged' (user tapped mini-window or X) -> schedules full repeatMinutes (10m)
    sm.onDismiss('acknowledged');
    expect(
      sm.getDiagnostics({
        timerStatus: 'idle',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
        nowMs: now,
      }).nextNudgeInSeconds,
    ).toBe(600);

    // Snooze strictly caps above 120m down to max 120m (2 hours)
    const until = sm.snooze(300 * 60_000, now);
    expect(until - now).toBe(120 * 60_000);
    expect(
      sm.tick({
        nowMs: now + 119 * 60_000,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
      }).snoozed,
    ).toBe(true);
    expect(
      sm.tick({
        nowMs: now + 120 * 60_000 + 10_000,
        deltaMs: 10_000,
        timerStatus: 'idle',
        systemIdleSeconds: 2,
        isMainWindowFocused: false,
      }).snoozed,
    ).toBe(false);
  });
});
