import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  setSheetsFetchImpl,
  useStudyStore,
} from '../../store/useStudyStore';
import type {
  ActiveTimerState,
  SessionUpdatePatch,
  StudySession,
} from '../../types/study';
import {
  buildDaySyncPayload,
  pushDayToSheets,
  type FetchLike,
} from '../sheetsSync';

function createMemorySyncAdapter(deviceId = 'win-sync-test') {
  const sessions = new Map<string, StudySession>();
  const settings = new Map<string, string>();
  const markedSyncedCalls: string[][] = [];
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
      markedSyncedCalls.push([...ids]);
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

  return { adapter, sessions, settings, markedSyncedCalls };
}

describe('Google Sheets Sync Service & Offline Queue', () => {
  let mem: ReturnType<typeof createMemorySyncAdapter>;

  beforeEach(async () => {
    mem = createMemorySyncAdapter('win-sync-test');
    setPlatformAdapter(mem.adapter);
    clearSheetsSyncDebounce();
    setSheetsFetchImpl(null);

    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
      sheetsSyncStatus: 'unconfigured',
      lastSheetsSyncAt: null,
      lastSheetsSyncError: null,
      pendingSheetDates: [],
    });
    await useStudyStore.getState().hydrate();
  });

  afterEach(() => {
    clearSheetsSyncDebounce();
    setSheetsFetchImpl(null);
    setPlatformAdapter(null);
  });

  test('1. buildDaySyncPayload computes accurate totals, breakdown, summary, and excludes soft-deleted sessions', () => {
    const date = '2026-12-12';
    const sessions: StudySession[] = [
      {
        id: 's-1',
        name: 'Lec 7B — Eigenvalues',
        subject: 'EM',
        date,
        startedAt: '2026-12-12T09:00:00.000Z',
        endedAt: '2026-12-12T10:30:00.000Z',
        rawMs: 90 * 60_000,
        subtractedMs: 15 * 60_000,
        totalMs: 75 * 60_000,
        note: 'Cayley-Hamilton theorem',
        createdAt: '2026-12-12T10:30:00.000Z',
        updatedAt: '2026-12-12T10:30:00.000Z',
        deletedAt: null,
        syncStatus: 'pending',
        deviceId: 'win-1',
      },
      {
        id: 's-2',
        name: 'Lec 4A — Graph Theory',
        subject: 'DM',
        date,
        startedAt: '2026-12-12T11:00:00.000Z',
        endedAt: '2026-12-12T11:55:00.000Z',
        rawMs: 55 * 60_000,
        subtractedMs: 0,
        totalMs: 55 * 60_000,
        note: '',
        createdAt: '2026-12-12T11:55:00.000Z',
        updatedAt: '2026-12-12T11:55:00.000Z',
        deletedAt: null,
        syncStatus: 'pending',
        deviceId: 'win-1',
      },
      {
        id: 's-deleted',
        name: 'Deleted Test Lecture',
        subject: 'OS',
        date,
        startedAt: '2026-12-12T12:00:00.000Z',
        endedAt: '2026-12-12T12:30:00.000Z',
        rawMs: 30 * 60_000,
        subtractedMs: 0,
        totalMs: 30 * 60_000,
        note: '',
        createdAt: '2026-12-12T12:30:00.000Z',
        updatedAt: '2026-12-12T12:30:00.000Z',
        deletedAt: '2026-12-12T12:35:00.000Z',
        syncStatus: 'pending',
        deviceId: 'win-1',
      },
    ];

    const payload = buildDaySyncPayload(
      date,
      sessions,
      5 * 3_600_000,
      'my-secret',
    );

    expect(payload.action).toBe('sync_day');
    expect(payload.secret).toBe('my-secret');
    expect(payload.date).toBe(date);
    expect(payload.dailyGoalMinutes).toBe(300);
    expect(payload.totalMinutes).toBe(130);
    expect(payload.totalFormatted).toBe('2h 10m');
    expect(payload.lectureCount).toBe(2);
    expect(payload.subjectBreakdown).toEqual({ EM: 75, DM: 55 });
    expect(payload.lecturesSummary).toBe(
      '[EM] Lec 7B — Eigenvalues (1h 15m); [DM] Lec 4A — Graph Theory (55m)',
    );
    expect(payload.sessions).toHaveLength(2);
    expect(payload.sessions[0]).toEqual({
      date,
      sessionId: 's-1',
      subject: 'EM',
      lectureName: 'Lec 7B — Eigenvalues',
      startTime: payload.sessions[0].startTime,
      endTime: payload.sessions[0].endTime,
      rawMinutes: 90,
      subtractedMinutes: 15,
      netMinutes: 75,
      netFormatted: '1h 15m',
      note: 'Cayley-Hamilton theorem',
      deviceId: 'win-1',
      updatedAt: '2026-12-12T10:30:00.000Z',
    });
  });

  test('2. pushDayToSheets uses CORS-safe text/plain header and handles success & failures', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const okFetch: FetchLike = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(
        JSON.stringify({ ok: true, date: '2026-12-12', sessionCount: 0 }),
        { status: 200 },
      );
    };

    const payload = buildDaySyncPayload('2026-12-12', [], 5 * 3_600_000, 'sec');
    const okRes = await pushDayToSheets(
      'https://script.google.com/macros/s/abc/exec',
      payload,
      okFetch,
    );

    expect(okRes.ok).toBe(true);
    expect(capturedUrl).toBe('https://script.google.com/macros/s/abc/exec');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.redirect).toBe('follow');
    expect((capturedInit?.headers as Record<string, string>)['Content-Type']).toBe(
      'text/plain;charset=utf-8',
    );

    // Server error response
    const errFetch: FetchLike = async () =>
      new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 200,
      });
    const errRes = await pushDayToSheets(
      'https://script.google.com/macros/s/abc/exec',
      payload,
      errFetch,
    );
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toBe('Unauthorized');

    // Network offline rejection
    const offlineFetch: FetchLike = async () => {
      throw new Error('Failed to fetch');
    };
    const netRes = await pushDayToSheets(
      'https://script.google.com/macros/s/abc/exec',
      payload,
      offlineFetch,
    );
    expect(netRes.ok).toBe(false);
    expect(netRes.error).toBe('Failed to fetch');
  });

  test('3. Store auto-queues date on save/subtract/delete, retains on failure, and clears + marks synced on retry', async () => {
    await useStudyStore
      .getState()
      .setSetting(
        'sheets_webhook_url',
        'https://script.google.com/macros/s/demo/exec',
      );
    // Disable auto-timer flush during manual offline test control; test explicit flush & auto-queueing
    await useStudyStore.getState().setSetting('sheets_auto_sync', 'false');

    const t0 = new Date(2026, 11, 12, 14, 0, 0).getTime();
    await useStudyStore.getState().start('OS Virtual Memory', 'OS', t0);
    const saved = await useStudyStore
      .getState()
      .saveAndReset(t0 + 40 * 60_000);

    expect(saved).not.toBeNull();
    expect(useStudyStore.getState().pendingSheetDates).toEqual(['2026-12-12']);
    expect(mem.settings.get('sheets_pending_dates')).toBe('["2026-12-12"]');

    // Offline flush fails -> date remains queued
    const offlineFetch: FetchLike = async () => {
      throw new Error('Network offline');
    };
    const failRes = await useStudyStore
      .getState()
      .flushPendingSheetSyncs(offlineFetch);
    expect(failRes.ok).toBe(false);
    expect(useStudyStore.getState().sheetsSyncStatus).toBe('error');
    expect(useStudyStore.getState().lastSheetsSyncError).toBe('Network offline');
    expect(useStudyStore.getState().pendingSheetDates).toEqual(['2026-12-12']);

    // Retry succeeds -> clears queue and marks session synced
    let pushedPayloads: Array<Record<string, unknown>> = [];
    const onlineFetch: FetchLike = async (_url, init) => {
      pushedPayloads.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const passRes = await useStudyStore
      .getState()
      .flushPendingSheetSyncs(onlineFetch);

    expect(passRes.ok).toBe(true);
    expect(useStudyStore.getState().sheetsSyncStatus).toBe('synced');
    expect(useStudyStore.getState().pendingSheetDates).toEqual([]);
    expect(mem.markedSyncedCalls).toEqual([[saved!.id]]);
    expect(useStudyStore.getState().sessions[0].syncStatus).toBe('synced');

    // subtractFromSavedSession re-queues date
    await useStudyStore.getState().subtractFromSavedSession(saved!.id, 10);
    expect(useStudyStore.getState().pendingSheetDates).toEqual(['2026-12-12']);

    // Flush again -> pushes updated 30m net duration
    await useStudyStore.getState().flushPendingSheetSyncs(onlineFetch);
    expect(pushedPayloads[pushedPayloads.length - 1].totalMinutes).toBe(30);

    // deleteSavedSession re-queues date so deleted session is removed from Sheet
    await useStudyStore.getState().deleteSavedSession(saved!.id);
    expect(useStudyStore.getState().pendingSheetDates).toEqual(['2026-12-12']);

    await useStudyStore.getState().flushPendingSheetSyncs(onlineFetch);
    expect(pushedPayloads[pushedPayloads.length - 1].lectureCount).toBe(0);
    expect(pushedPayloads[pushedPayloads.length - 1].totalMinutes).toBe(0);
    expect(useStudyStore.getState().pendingSheetDates).toEqual([]);
  });
});
