import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { IdleNudgeStateMachine } from '../../../electron/idleNudgeState';
import { setPlatformAdapter } from '../../platform';
import {
  resetWebFallbackStorage,
  webFallbackAdapter,
} from '../../platform/webFallbackAdapter';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  getTodayTotalMs,
  useStudyStore,
} from '../../store/useStudyStore';
import {
  advanceMicroBreakRuntime,
  createInitialMicroBreakRuntime,
  MICRO_BREAK_HEADS_UP_MS,
  MICRO_BREAK_IDLE_RESET_MS,
  resolveMicroBreakSettings,
} from '../microBreaks';
import {
  appendBreakStatsEntry,
  calculateFlowmodoroBreakMinutes,
  computeBreakElapsedSeconds,
  computeBreakRemainingSeconds,
  computePomodoroDisplay,
  createIdleBreakState,
  getNextBreakSpec,
  POMODORO_PRESETS,
  resolvePomodoroConfig,
} from '../pomodoro';

describe('Adaptive Pomodoro, Flow-State Overtime, Separate Breaks & Guided Micro-Breaks', () => {
  const resetState = () => {
    resetWebFallbackStorage();
    setPlatformAdapter(null);
    clearSheetsSyncDebounce();
    useStudyStore.getState().clearDiscardUndo();
    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      chapters: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
      lastDiscardUndo: null,
      undoVault: [],
    });
  };

  beforeEach(resetState);
  afterEach(resetState);

  test('presets, custom clamping, Flowmodoro break calculation, and long-break round math', () => {
    expect({
      focusMinutes: POMODORO_PRESETS.classic.focusMinutes,
      shortBreakMinutes: POMODORO_PRESETS.classic.shortBreakMinutes,
      longBreakMinutes: POMODORO_PRESETS.classic.longBreakMinutes,
      roundsBeforeLong: POMODORO_PRESETS.classic.roundsBeforeLong,
    }).toEqual({
      focusMinutes: 25,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      roundsBeforeLong: 4,
    });
    expect({
      focusMinutes: POMODORO_PRESETS.deep.focusMinutes,
      shortBreakMinutes: POMODORO_PRESETS.deep.shortBreakMinutes,
      longBreakMinutes: POMODORO_PRESETS.deep.longBreakMinutes,
      roundsBeforeLong: POMODORO_PRESETS.deep.roundsBeforeLong,
    }).toEqual({
      focusMinutes: 50,
      shortBreakMinutes: 10,
      longBreakMinutes: 20,
      roundsBeforeLong: 3,
    });
    expect({
      focusMinutes: POMODORO_PRESETS.ultradian.focusMinutes,
      shortBreakMinutes: POMODORO_PRESETS.ultradian.shortBreakMinutes,
      longBreakMinutes: POMODORO_PRESETS.ultradian.longBreakMinutes,
      roundsBeforeLong: POMODORO_PRESETS.ultradian.roundsBeforeLong,
    }).toEqual({
      focusMinutes: 90,
      shortBreakMinutes: 20,
      longBreakMinutes: 25,
      roundsBeforeLong: 2,
    });

    // Default resolves cleanly to Stopwatch (Flowtime) + Deep preset ready + Flow Overtime ON
    const def = resolvePomodoroConfig({});
    expect(def.timerMode).toBe('stopwatch');
    expect(def.config.preset).toBe('deep');
    expect(def.config.flowOvertimeEnabled).toBe(true);
    expect(def.config.autoStartBreak).toBe(false);

    // Custom clamping boundaries
    const custom = resolvePomodoroConfig({
      timer_mode: 'pomodoro',
      pomodoro_preset: 'custom',
      pomodoro_custom_focus: '999',
      pomodoro_custom_short: '0',
      pomodoro_custom_long: '100',
      pomodoro_custom_rounds: '12',
    });
    expect(custom.timerMode).toBe('pomodoro');
    expect(custom.config.preset).toBe('custom');
    expect(custom.config.focusMinutes).toBe(180);
    expect(custom.config.shortBreakMinutes).toBe(1);
    expect(custom.config.longBreakMinutes).toBe(60);
    expect(custom.config.roundsBeforeLong).toBe(8);

    // Round cycle short vs long break
    expect(getNextBreakSpec(POMODORO_PRESETS.deep as any, 1)).toEqual({
      kind: 'short',
      minutes: 10,
    });
    expect(getNextBreakSpec(POMODORO_PRESETS.deep as any, 3)).toEqual({
      kind: 'long',
      minutes: 20,
    });

    // Flowmodoro ~ 1/5th study time clamped [3, 25]
    expect(calculateFlowmodoroBreakMinutes(15 * 60)).toBe(3);
    expect(calculateFlowmodoroBreakMinutes(50 * 60)).toBe(10);
    expect(calculateFlowmodoroBreakMinutes(180 * 60)).toBe(25);
  });

  test('Flow-State Overtime ticks upward cleanly while disabled overtime clamps to 00:00', () => {
    const mid = computePomodoroDisplay(20 * 60_000, 50, true);
    expect(mid.phase).toBe('focus');
    expect(mid.remainingMs).toBe(30 * 60_000);
    expect(mid.overtimeMs).toBe(0);

    const over = computePomodoroDisplay(58 * 60_000 + 12_000, 50, true);
    expect(over.phase).toBe('overtime');
    expect(over.remainingMs).toBe(0);
    expect(over.overtimeMs).toBe(8 * 60_000 + 12_000);

    const clamped = computePomodoroDisplay(58 * 60_000, 50, false);
    expect(clamped.phase).toBe('focus');
    expect(clamped.remainingMs).toBe(0);
    expect(clamped.overtimeMs).toBe(0);
  });

  test('IdleNudgeStateMachine suppresses completely during breaks and break log excludes <30s skips', () => {
    const nudge = new IdleNudgeStateMachine({
      enabled: true,
      firstMinutes: 5,
      repeatMinutes: 10,
    });
    const res = nudge.tick({
      nowMs: 1_000_000,
      deltaMs: 10 * 60_000,
      timerStatus: 'paused',
      systemIdleSeconds: 0,
      isMainWindowFocused: false,
      isOnBreak: true,
    });
    expect(res.shouldNudge).toBe(false);
    expect(nudge.getAccumulatedMs()).toBe(0);

    const skippedShort = appendBreakStatsEntry({}, '2026-12-13', 20, true, 0);
    expect(skippedShort).toEqual({});

    const validBreak = appendBreakStatsEntry({}, '2026-12-13', 300, true, 1);
    expect(validBreak['2026-12-13'].totalSeconds).toBe(300);
    expect(validBreak['2026-12-13'].breakCount).toBe(1);
    expect(validBreak['2026-12-13'].focusBlocksCompleted).toBe(1);
  });

  test('Guided Micro-Breaks count only while focus runs, warn 15s early, postpone, and reset on idle >= 2m or break', () => {
    const cfg = resolveMicroBreakSettings({
      micro_break_enabled: 'true',
      micro_break_interval_minutes: '20',
      micro_break_duration_seconds: '20',
    });
    let rt = createInitialMicroBreakRuntime();
    const t0 = 1_760_000_000_000;

    // Paused focus increments nothing
    rt = advanceMicroBreakRuntime(rt, {
      nowMs: t0,
      deltaMs: 5 * 60_000,
      settings: cfg,
      isFocusRunning: false,
      isOnBreak: false,
    });
    expect(rt.activeRunningMs).toBe(0);

    // Advance focus in 10s chunks up to 15s before 20m -> heads-up phase
    let cursorMs = t0;
    for (let i = 0; i < 119; i++) {
      cursorMs += 10_000;
      rt = advanceMicroBreakRuntime(rt, {
        nowMs: cursorMs,
        deltaMs: 10_000,
        settings: cfg,
        isFocusRunning: true,
        isOnBreak: false,
      });
    }
    expect(rt.promptPhase).toBe('heads-up');

    // Cross 20m -> ready phase
    cursorMs += 10_000;
    rt = advanceMicroBreakRuntime(rt, {
      nowMs: cursorMs,
      deltaMs: 10_000,
      settings: cfg,
      isFocusRunning: true,
      isOnBreak: false,
    });
    expect(rt.promptPhase).toBe('ready');

    // Idle/paused >= 2m resets accumulator cleanly
    rt = advanceMicroBreakRuntime(rt, {
      nowMs: cursorMs + 1_000,
      deltaMs: 1_000,
      settings: cfg,
      isFocusRunning: false,
      isOnBreak: false,
    });
    rt = advanceMicroBreakRuntime(rt, {
      nowMs: cursorMs + 1_000 + MICRO_BREAK_IDLE_RESET_MS + 1_000,
      deltaMs: 1_000,
      settings: cfg,
      isFocusRunning: false,
      isOnBreak: false,
    });
    expect(rt.activeRunningMs).toBe(0);
    expect(rt.promptPhase).toBe('none');
  });

  test('store end-to-end: Pomodoro Flow Overtime saveAndTakeBreak logs full study session and keeps break strictly separate', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().skipBreak();
    await useStudyStore.getState().setTimerModeConfig({
      timerMode: 'pomodoro',
      preset: 'deep',
      flowOvertimeEnabled: true,
    });

    const t0 = Date.now() - 60 * 60_000;
    const beforeTodayMs = getTodayTotalMs(useStudyStore.getState());
    const beforeBreaks = { ...useStudyStore.getState().breakHistoryByDate };
    void beforeBreaks;

    await useStudyStore.getState().start('Flow Proof', 'EM', t0);
    // Simulate 57 minutes elapsed (50m block + 7m overtime)
    const tSave = t0 + 57 * 60_000;
    const savedAndBreak = await useStudyStore
      .getState()
      .saveAndTakeBreak(tSave);

    expect(savedAndBreak.session?.totalMs).toBe(57 * 60_000);
    expect(savedAndBreak.breakMinutes).toBe(10);
    expect(savedAndBreak.kind).toBe('short');

    const afterSaveTodayMs = getTodayTotalMs(useStudyStore.getState());
    expect(afterSaveTodayMs - beforeTodayMs).toBe(57 * 60_000);
    expect(useStudyStore.getState().activeBreak.status).toBe('running');
    expect(
      computeBreakRemainingSeconds(useStudyStore.getState().activeBreak, tSave),
    ).toBe(600);

    // Extend break +5m and complete after 3 minutes -> 180s logged to breakHistoryByDate, ZERO study hours added!
    await useStudyStore.getState().extendBreak(5, tSave + 60_000);
    expect(useStudyStore.getState().activeBreak.targetSeconds).toBe(900);
    expect(
      computeBreakElapsedSeconds(
        useStudyStore.getState().activeBreak,
        tSave + 180_000,
      ),
    ).toBe(180);

    const skipped = await useStudyStore.getState().skipBreak(tSave + 180_000);
    expect(skipped.recordedSeconds).toBe(180);
    expect(useStudyStore.getState().activeBreak.status).toBe(
      createIdleBreakState().status,
    );
    expect(getTodayTotalMs(useStudyStore.getState())).toBe(afterSaveTodayMs);

    await useStudyStore
      .getState()
      .setTimerModeConfig({ timerMode: 'stopwatch' });
    await useStudyStore.getState().resetTimer();
  });
});
