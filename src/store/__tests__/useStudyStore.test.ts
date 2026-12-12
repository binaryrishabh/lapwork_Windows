import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import { formatGoalHours } from '../../utils/formatTime';
import {
  getLocalDateKey,
  type ActiveTimerState,
  type SessionUpdatePatch,
  type StudySession,
} from '../../types/study';
import {
  computeNetElapsedMs,
  computeRawElapsedMs,
  createIdleTimerState,
  getTodayBreakdownBySubject,
  getTodaySessions,
  getTodayTotalMs,
  useStudyStore,
} from '../useStudyStore';

function createMemoryAdapter(deviceId = 'test-win-device'): {
  adapter: PlatformAdapter;
  sessions: Map<string, StudySession>;
  settings: Map<string, string>;
  getSavedTimer: () => ActiveTimerState | null;
} {
  const sessions = new Map<string, StudySession>();
  const settings = new Map<string, string>();
  let activeTimer: ActiveTimerState | null = null;

  const adapter: PlatformAdapter = {
    async getSessions() {
      return Array.from(sessions.values()).filter((s) => !s.deletedAt);
    },
    async getAllSessionsIncludingDeleted() {
      return Array.from(sessions.values());
    },
    async getSessionsByDate(dateKey: string) {
      return Array.from(sessions.values()).filter(
        (s) => !s.deletedAt && s.date.startsWith(dateKey),
      );
    },
    async saveSession(session: StudySession) {
      sessions.set(session.id, { ...session });
    },
    async upsertSession(session: StudySession) {
      sessions.set(session.id, { ...session });
    },
    async updateSession(id: string, patch: SessionUpdatePatch) {
      const existing = sessions.get(id);
      if (!existing) return;
      sessions.set(id, {
        ...existing,
        ...patch,
        updatedAt: new Date().toISOString(),
        syncStatus: 'pending',
      });
    },
    async softDeleteSession(id: string) {
      const existing = sessions.get(id);
      if (!existing) return;
      const nowIso = new Date().toISOString();
      sessions.set(id, {
        ...existing,
        deletedAt: nowIso,
        updatedAt: nowIso,
        syncStatus: 'pending',
      });
    },
    async markSessionsSynced(ids: string[]) {
      for (const id of ids) {
        const existing = sessions.get(id);
        if (existing) {
          sessions.set(id, { ...existing, syncStatus: 'synced' });
        }
      }
    },
    async getActiveTimerState() {
      return activeTimer ? { ...activeTimer } : null;
    },
    async saveActiveTimerState(state: ActiveTimerState) {
      activeTimer = { ...state };
    },
    async getSettings() {
      return Object.fromEntries(settings.entries());
    },
    async setSetting(key: string, value: string) {
      settings.set(key, value);
    },
    async getDeviceId() {
      return deviceId;
    },
  };

  return {
    adapter,
    sessions,
    settings,
    getSavedTimer: () => activeTimer,
  };
}

describe('useStudyStore', () => {
  let mem: ReturnType<typeof createMemoryAdapter>;

  beforeEach(async () => {
    mem = createMemoryAdapter('win-test-1');
    setPlatformAdapter(mem.adapter);
    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
    });
    await useStudyStore.getState().hydrate();
  });

  afterEach(() => {
    setPlatformAdapter(null);
  });

  test('1. Start, advance time, Pause, Resume — accurate elapsed calculation with zero drift', async () => {
    const t0 = 1_700_000_000_000;
    const store = useStudyStore.getState();

    await store.start('OS Lecture 4: Deadlocks', 'OS', t0);
    let timer = useStudyStore.getState().activeTimer;
    expect(timer.status).toBe('running');
    expect(timer.lectureName).toBe('OS Lecture 4: Deadlocks');
    expect(timer.subject).toBe('OS');
    expect(timer.version).toBe(1);
    expect(timer.updatedByDeviceId).toBe('win-test-1');

    // Advance 25 minutes while running
    const t1 = t0 + 25 * 60_000;
    expect(computeNetElapsedMs(timer, t1)).toBe(25 * 60_000);

    // Pause at t1
    await useStudyStore.getState().pause(t1);
    timer = useStudyStore.getState().activeTimer;
    expect(timer.status).toBe('paused');
    expect(timer.startedAtEpochMs).toBeNull();
    expect(timer.accumulatedMs).toBe(25 * 60_000);
    expect(timer.version).toBe(2);

    // Time passes while paused (10 minutes) — elapsed must NOT advance
    const t2 = t1 + 10 * 60_000;
    expect(computeNetElapsedMs(timer, t2)).toBe(25 * 60_000);

    // Resume at t2, advance another 15 minutes to t3 -> total 40 minutes
    await useStudyStore.getState().resume(t2);
    timer = useStudyStore.getState().activeTimer;
    expect(timer.status).toBe('running');
    expect(timer.startedAtEpochMs).toBe(t2);
    expect(timer.version).toBe(3);

    const t3 = t2 + 15 * 60_000;
    expect(computeNetElapsedMs(timer, t3)).toBe(40 * 60_000);
    expect(mem.getSavedTimer()?.version).toBe(3);
  });

  test('2. subtractActiveTime while running and while paused (-5m, -15m, -30m, -60m, clamp at 0)', async () => {
    const t0 = 1_700_000_000_000;
    await useStudyStore.getState().start('DBMS Indexing', 'DBMS', t0);

    // Running for 65 minutes
    const t1 = t0 + 65 * 60_000;
    const res5 = await useStudyStore.getState().subtractActiveTime(5, t1);
    expect(res5).toEqual({ deductedMs: 5 * 60_000, remainingMs: 60 * 60_000 });
    expect(computeNetElapsedMs(useStudyStore.getState().activeTimer, t1)).toBe(
      60 * 60_000,
    );
    expect(computeRawElapsedMs(useStudyStore.getState().activeTimer, t1)).toBe(
      65 * 60_000,
    );

    // Advance 5m -> 65m net, subtract 15m -> 50m net
    const t2 = t1 + 5 * 60_000;
    const res15 = await useStudyStore.getState().subtractActiveTime(15, t2);
    expect(res15).toEqual({
      deductedMs: 15 * 60_000,
      remainingMs: 50 * 60_000,
    });

    // Pause at t2, subtract 30m -> 20m net
    await useStudyStore.getState().pause(t2);
    const res30 = await useStudyStore.getState().subtractActiveTime(30, t2);
    expect(res30).toEqual({
      deductedMs: 30 * 60_000,
      remainingMs: 20 * 60_000,
    });
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');

    // Subtract 60m when only 20m remains -> clamps cleanly at 0
    const res60 = await useStudyStore.getState().subtractActiveTime(60, t2);
    expect(res60).toEqual({ deductedMs: 20 * 60_000, remainingMs: 0 });
    expect(useStudyStore.getState().activeTimer.accumulatedMs).toBe(0);
    expect(useStudyStore.getState().activeTimer.subtractedMs).toBe(
      (5 + 15 + 30 + 20) * 60_000,
    );
  });

  test('3. saveAndReset persists rawMs, subtractedMs, totalMs, local YYYY-MM-DD date, and rejects <1s', async () => {
    const t0 = new Date(2026, 11, 12, 23, 40, 0).getTime(); // 23:40 local
    await useStudyStore.getState().start('CN TCP Congestion', 'CN', t0);

    // Reject < 1000ms without resetting timer
    const rejected = await useStudyStore.getState().saveAndReset(t0 + 500);
    expect(rejected).toBeNull();
    expect(useStudyStore.getState().activeTimer.status).toBe('running');

    // Advance 50 minutes, subtract 10 minutes -> raw 50m, subtracted 10m, net 40m
    const t1 = t0 + 50 * 60_000;
    await useStudyStore.getState().subtractActiveTime(10, t1);
    const saved = await useStudyStore.getState().saveAndReset(t1);

    expect(saved).not.toBeNull();
    expect(saved?.name).toBe('CN TCP Congestion');
    expect(saved?.subject).toBe('CN');
    expect(saved?.rawMs).toBe(50 * 60_000);
    expect(saved?.subtractedMs).toBe(10 * 60_000);
    expect(saved?.totalMs).toBe(40 * 60_000);
    expect(saved?.date).toBe(getLocalDateKey(new Date(t1)));
    expect(saved?.syncStatus).toBe('pending');
    expect(saved?.deviceId).toBe('win-test-1');

    expect(useStudyStore.getState().activeTimer.status).toBe('idle');
    expect(mem.sessions.size).toBe(1);
  });

  test('4. saveAndStartNext saves previous lecture and starts next inheriting subject if omitted', async () => {
    const t0 = Date.now() - 45 * 60_000;
    await useStudyStore.getState().start('Algo DP Part 1', 'Algo', t0);

    const t1 = t0 + 45 * 60_000;
    const savedPrev = await useStudyStore
      .getState()
      .saveAndStartNext('Algo DP Part 2', undefined, t1);

    expect(savedPrev?.name).toBe('Algo DP Part 1');
    expect(savedPrev?.subject).toBe('Algo');
    expect(savedPrev?.totalMs).toBe(45 * 60_000);

    const current = useStudyStore.getState().activeTimer;
    expect(current.status).toBe('running');
    expect(current.lectureName).toBe('Algo DP Part 2');
    expect(current.subject).toBe('Algo');
    expect(current.startedAtEpochMs).toBe(t1);
    expect(current.accumulatedMs).toBe(0);
    expect(current.subtractedMs).toBe(0);

    // Override subject on next transition
    const t2 = t1 + 30 * 60_000;
    const savedSecond = await useStudyStore
      .getState()
      .saveAndStartNext('TOC Pushdown Automata', 'TOC', t2);
    expect(savedSecond?.subject).toBe('Algo');
    expect(useStudyStore.getState().activeTimer.subject).toBe('TOC');
    expect(useStudyStore.getState().sessions.length).toBe(2);
  });

  test('5. subtractFromSavedSession & editSavedSession clamp at 0 and update daily totals', async () => {
    const now = Date.now();
    const t0 = now - 60 * 60_000;
    await useStudyStore.getState().start('EM Linear Algebra', 'EM', t0);
    const s1 = await useStudyStore.getState().saveAndReset(t0 + 40 * 60_000);
    expect(s1).not.toBeNull();

    await useStudyStore.getState().start('OS Paging', 'OS', t0);
    const s2 = await useStudyStore.getState().saveAndReset(t0 + 20 * 60_000);
    expect(s2).not.toBeNull();

    const todayKey = getLocalDateKey(new Date(t0 + 40 * 60_000));
    expect(getTodayTotalMs(useStudyStore.getState(), todayKey)).toBe(60 * 60_000);

    // Subtract 15m from s1 (40m -> 25m)
    const sub1 = await useStudyStore
      .getState()
      .subtractFromSavedSession(s1!.id, 15);
    expect(sub1).toEqual({
      deductedMs: 15 * 60_000,
      remainingMs: 25 * 60_000,
    });

    // Subtract 30m from s2 (20m -> 0m clamped)
    const sub2 = await useStudyStore
      .getState()
      .subtractFromSavedSession(s2!.id, 30);
    expect(sub2).toEqual({ deductedMs: 20 * 60_000, remainingMs: 0 });

    // Edit s1 totalMs from 25m down to 20m and rename
    await useStudyStore.getState().editSavedSession(s1!.id, {
      name: 'EM Eigenvalues',
      totalMs: 20 * 60_000,
      note: 'Revised notes',
    });

    const updatedS1 = useStudyStore
      .getState()
      .sessions.find((s) => s.id === s1!.id);
    expect(updatedS1?.name).toBe('EM Eigenvalues');
    expect(updatedS1?.totalMs).toBe(20 * 60_000);
    expect(updatedS1?.subtractedMs).toBe(20 * 60_000);
    expect(updatedS1?.note).toBe('Revised notes');

    expect(getTodaySessions(useStudyStore.getState(), todayKey).length).toBe(2);
    expect(getTodayTotalMs(useStudyStore.getState(), todayKey)).toBe(20 * 60_000);
    expect(getTodayBreakdownBySubject(useStudyStore.getState(), todayKey)).toEqual({
      EM: 20 * 60_000,
      OS: 0,
    });
  });

  test('6. applyRemoteTimerState ignores stale updates and accepts newer remote states', async () => {
    const t0 = 1_700_000_000_000;
    await useStudyStore.getState().start('COA Pipelining', 'COA', t0);
    const local = useStudyStore.getState().activeTimer;

    // Stale timestamp -> ignored
    const staleByTime: ActiveTimerState = {
      ...local,
      lectureName: 'Stale Lecture',
      version: local.version + 10,
      updatedAtEpochMs: local.updatedAtEpochMs - 1000,
      updatedByDeviceId: 'android-1',
    };
    expect(await useStudyStore.getState().applyRemoteTimerState(staleByTime)).toBe(
      false,
    );
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('COA Pipelining');

    // Equal timestamp, lower or equal version -> ignored
    const staleByVersion: ActiveTimerState = {
      ...local,
      lectureName: 'Same Version Lecture',
      version: local.version,
      updatedAtEpochMs: local.updatedAtEpochMs,
      updatedByDeviceId: 'android-1',
    };
    expect(
      await useStudyStore.getState().applyRemoteTimerState(staleByVersion),
    ).toBe(false);

    // Equal timestamp, higher version -> accepted
    const newerByVersion: ActiveTimerState = {
      ...local,
      lectureName: 'Android Edited Pipelining',
      version: local.version + 1,
      updatedAtEpochMs: local.updatedAtEpochMs,
      updatedByDeviceId: 'android-1',
    };
    expect(
      await useStudyStore.getState().applyRemoteTimerState(newerByVersion),
    ).toBe(true);
    expect(useStudyStore.getState().activeTimer.lectureName).toBe(
      'Android Edited Pipelining',
    );

    // Newer timestamp -> accepted
    const newerByTime: ActiveTimerState = {
      ...newerByVersion,
      status: 'paused',
      startedAtEpochMs: null,
      accumulatedMs: 120_000,
      version: 1,
      updatedAtEpochMs: local.updatedAtEpochMs + 5000,
      updatedByDeviceId: 'android-1',
    };
    expect(await useStudyStore.getState().applyRemoteTimerState(newerByTime)).toBe(
      true,
    );
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().activeTimer.accumulatedMs).toBe(120_000);
  });

  test('7. refreshTodayBucket updates todaySessions across local midnight rollover and formatGoalHours handles fractions', async () => {
    const day1Evening = new Date(2026, 11, 12, 23, 30, 0, 0).getTime();
    const day2Morning = new Date(2026, 11, 13, 0, 5, 0, 0).getTime();

    await useStudyStore.getState().start('Late Night DSA', 'DS', day1Evening);
    const saved = await useStudyStore
      .getState()
      .saveAndReset(day1Evening + 20 * 60_000);
    expect(saved?.date).toBe('2026-12-12');

    // Simulate store hydrated/operating on 2026-12-12
    useStudyStore.getState().refreshTodayBucket(day1Evening + 25 * 60_000);
    expect(useStudyStore.getState().currentDateKey).toBe('2026-12-12');
    expect(useStudyStore.getState().todaySessions).toHaveLength(1);

    // Roll over across midnight to 2026-12-13
    const rolled = useStudyStore.getState().refreshTodayBucket(day2Morning);
    expect(rolled).toBe(true);
    expect(useStudyStore.getState().currentDateKey).toBe('2026-12-13');
    expect(useStudyStore.getState().todaySessions).toHaveLength(0);

    // Calling again on the same date with unchanged sessions returns false (no churn)
    expect(useStudyStore.getState().refreshTodayBucket(day2Morning + 30_000)).toBe(false);

    // Fractional goal formatting
    expect(formatGoalHours(5 * 3_600_000)).toBe('5h');
    expect(formatGoalHours(5.5 * 3_600_000)).toBe('5.5h');
    expect(formatGoalHours(10 * 3_600_000)).toBe('10h');
    expect(formatGoalHours(7.25 * 3_600_000)).toBe('7.3h');
  });

  test('8. adjustActiveTimerByMs & adjustSavedSessionByMs support positive (+) and negative (-) adjustments cleanly', async () => {
    const t0 = 1_700_000_000_000;

    // 1) Add +10m while idle -> starts timer pre-credited with +10m net, 0m raw
    const idleAdd = await useStudyStore
      .getState()
      .adjustActiveTimerByMs(10 * 60_000, t0);
    expect(idleAdd).toEqual({
      deltaMs: 10 * 60_000,
      remainingMs: 10 * 60_000,
    });
    let timer = useStudyStore.getState().activeTimer;
    expect(timer.status).toBe('running');
    expect(computeNetElapsedMs(timer, t0)).toBe(10 * 60_000);
    expect(computeRawElapsedMs(timer, t0)).toBe(0);
    expect(timer.subtractedMs).toBe(-10 * 60_000);

    // 2) Advance 20m -> 30m net, 20m raw, then add +5m -> 35m net, 20m raw
    const t1 = t0 + 20 * 60_000;
    const addMore = await useStudyStore
      .getState()
      .adjustActiveTimerByMs(5 * 60_000, t1);
    expect(addMore).toEqual({
      deltaMs: 5 * 60_000,
      remainingMs: 35 * 60_000,
    });
    timer = useStudyStore.getState().activeTimer;
    expect(timer.subtractedMs).toBe(-15 * 60_000);
    expect(computeRawElapsedMs(timer, t1)).toBe(20 * 60_000);

    // 3) Subtract 10m -> 25m net, 20m raw, -5m subtracted
    const subSome = await useStudyStore
      .getState()
      .adjustActiveTimerByMs(-10 * 60_000, t1);
    expect(subSome).toEqual({
      deltaMs: -10 * 60_000,
      remainingMs: 25 * 60_000,
    });
    const saved = await useStudyStore.getState().saveAndReset(t1);
    expect(saved?.totalMs).toBe(25 * 60_000);
    expect(saved?.rawMs).toBe(20 * 60_000);
    expect(saved?.subtractedMs).toBe(-5 * 60_000);

    // 4) Saved session +15m then -25m -> 40m then 15m (raw 20m preserved, sign flips cleanly)
    const savedPlus = await useStudyStore
      .getState()
      .adjustSavedSessionByMs(saved!.id, 15 * 60_000);
    expect(savedPlus).toEqual({
      deltaMs: 15 * 60_000,
      remainingMs: 40 * 60_000,
    });
    expect(
      useStudyStore.getState().sessions.find((s) => s.id === saved!.id)
        ?.subtractedMs,
    ).toBe(-20 * 60_000);

    const savedMinus = await useStudyStore
      .getState()
      .adjustSavedSessionByMs(saved!.id, -25 * 60_000);
    expect(savedMinus).toEqual({
      deltaMs: -25 * 60_000,
      remainingMs: 15 * 60_000,
    });
    const finalSession = useStudyStore
      .getState()
      .sessions.find((s) => s.id === saved!.id);
    expect(finalSession?.rawMs).toBe(20 * 60_000);
    expect(finalSession?.subtractedMs).toBe(5 * 60_000);

    // 5) Starting from idle with +15m and saving immediately (<1s raw, >=1s net) succeeds
    await useStudyStore.getState().adjustActiveTimerByMs(15 * 60_000, t1);
    const immediateSaved = await useStudyStore.getState().saveAndReset(t1 + 200);
    expect(immediateSaved).not.toBeNull();
    expect(immediateSaved?.totalMs).toBe(15 * 60_000 + 200);
    expect(immediateSaved?.rawMs).toBe(200);
    expect(immediateSaved?.subtractedMs).toBe(-15 * 60_000);
  });
});
