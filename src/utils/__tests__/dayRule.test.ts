import { afterEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import {
  computeNetElapsedMs,
  createIdleTimerState,
  isSingleKeyShortcutsEnabled,
  useStudyStore,
} from '../../store/useStudyStore';
import type { ActiveTimerState, StudySession } from '../../types/study';
import { computeDayRuleModel } from '../dayRule';
import { splitInkClock, splitInkClockSeconds } from '../inkClock';

function makeSession(overrides: Partial<StudySession>): StudySession {
  return {
    id: overrides.id ?? 's-1',
    name: overrides.name ?? 'Session',
    subject: overrides.subject ?? 'General',
    date: overrides.date ?? '2026-12-14',
    startedAt: overrides.startedAt ?? '2026-12-14T08:00:00.000Z',
    endedAt: overrides.endedAt ?? '2026-12-14T09:00:00.000Z',
    rawMs: overrides.rawMs ?? 3_600_000,
    subtractedMs: overrides.subtractedMs ?? 0,
    totalMs: overrides.totalMs ?? 3_600_000,
    note: overrides.note ?? '',
    createdAt: overrides.createdAt ?? '2026-12-14T09:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-14T09:00:00.000Z',
    deletedAt: overrides.deletedAt ?? null,
    syncStatus: 'synced',
    deviceId: 'dev-1',
  };
}

describe('Ink & Rule Day Rule & Clock helpers (v3.8.0)', () => {
  afterEach(() => {
    setPlatformAdapter(null);
    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
      autoPausedNotice: null,
    });
  });

  test('computeDayRuleModel places chronological saved sessions, splits overtime, and clamps domain to max(goal, total)', () => {
    const sessions: StudySession[] = [
      makeSession({
        id: 'later',
        name: 'Afternoon Algorithms',
        subject: 'Algo',
        startedAt: '2026-12-14T10:00:00.000Z',
        totalMs: 3600 * 1000, // 1h
      }),
      makeSession({
        id: 'earlier',
        name: 'Morning Math',
        subject: 'EM',
        startedAt: '2026-12-14T05:00:00.000Z',
        totalMs: 1800 * 1000, // 30m
      }),
      makeSession({
        id: 'deleted',
        name: 'Deleted',
        deletedAt: '2026-12-14T11:00:00.000Z',
        totalMs: 3600 * 1000,
      }),
      makeSession({
        id: 'other-day',
        date: '2026-12-13',
        startedAt: '2026-12-13T10:00:00.000Z',
        totalMs: 3600 * 1000,
      }),
    ];

    // Total saved = 5400s (1.5h), active net = 2400s (40m) including 600s overtime -> total 7800s vs 7200s goal
    const model = computeDayRuleModel({
      sessions,
      todayKey: '2026-12-14',
      goalSeconds: 7200,
      activeStatus: 'running',
      activeNetMs: 2400 * 1000,
      activeOvertimeSeconds: 600,
      activeTitle: 'OS Locks',
      activeSubject: 'OS',
    });

    expect(model.savedSeconds).toBe(5400);
    expect(model.activeSeconds).toBe(2400);
    expect(model.overtimeSeconds).toBe(600);
    expect(model.totalSeconds).toBe(7800);
    expect(model.domainSeconds).toBe(7800);
    expect(Math.abs(model.goalPct - (7200 / 7800) * 100) < 0.001).toBe(true);

    expect(model.segments.map((s) => s.id)).toEqual([
      'earlier',
      'later',
      'active-base',
      'active-overtime',
    ]);
    expect(model.segments[0].durationSeconds).toBe(1800);
    expect(model.segments[1].startOffsetSeconds).toBe(1800);
    expect(model.segments[2].durationSeconds).toBe(1800);
    expect(model.segments[3].durationSeconds).toBe(600);
  });

  test('splitInkClock & splitInkClockSeconds format sub-1h, >=1h, and overtime cleanly', () => {
    expect(splitInkClock((24 * 60 + 8) * 1000)).toEqual({
      prefix: '',
      main: '24',
      secs: ':08',
      fullText: '24:08',
    });

    expect(splitInkClock((3600 + 24 * 60 + 8) * 1000)).toEqual({
      prefix: '',
      main: '1:24',
      secs: ':08',
      fullText: '1:24:08',
    });

    expect(splitInkClockSeconds(4 * 60 + 12, { plusPrefix: true })).toEqual({
      prefix: '+',
      main: '04',
      secs: ':12',
      fullText: '+04:12',
    });
  });

  test('isSingleKeyShortcutsEnabled defaults true and respects explicit false', () => {
    expect(isSingleKeyShortcutsEnabled({})).toBe(true);
    expect(isSingleKeyShortcutsEnabled({ single_key_shortcuts: 'true' })).toBe(
      true,
    );
    expect(isSingleKeyShortcutsEnabled({ single_key_shortcuts: 'false' })).toBe(
      false,
    );
  });

  test('addBackCameraGrace restores subtracted camera grace seconds and clears autoPausedNotice', async () => {
    const mockAdapter: PlatformAdapter = {
      async getSessions() {
        return [];
      },
      async getAllSessionsIncludingDeleted() {
        return [];
      },
      async getSessionsByDate() {
        return [];
      },
      async saveSession() {},
      async upsertSession() {},
      async updateSession() {},
      async softDeleteSession() {},
      async markSessionsSynced() {},
      async getActiveTimerState() {
        return null;
      },
      async saveActiveTimerState(_state: ActiveTimerState) {},
      async getSettings() {
        return {};
      },
      async setSetting() {},
      async getChapters() {
        return [];
      },
      async upsertChapter() {},
      async saveChaptersBulk() {},
      async deleteChapter() {},
      async getDeviceId() {
        return 'dev-test';
      },
    };
    setPlatformAdapter(mockAdapter);

    useStudyStore.setState({
      deviceId: 'dev-test',
      activeTimer: {
        ...createIdleTimerState('dev-test', 1, 1000),
        status: 'paused',
        sessionId: 'sess-1',
        accumulatedMs: 5 * 60_000,
        subtractedMs: 45_000,
        subtractedSeconds: 45,
      },
      autoPausedNotice: {
        subtractedSeconds: 45,
        timestamp: 2000,
      },
    });

    const res = await useStudyStore.getState().addBackCameraGrace(3000);
    expect(res.addedBackSeconds).toBe(45);
    const updated = useStudyStore.getState();
    expect(updated.autoPausedNotice).toBeNull();
    expect(updated.activeTimer.subtractedSeconds).toBe(0);
    expect(computeNetElapsedMs(updated.activeTimer, 3000)).toBe(5 * 60_000 + 45_000);
  });
});
