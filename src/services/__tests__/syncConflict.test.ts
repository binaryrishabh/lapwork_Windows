import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  useStudyStore,
} from '../../store/useStudyStore';
import type {
  ActiveTimerState,
  SessionUpdatePatch,
  StudySession,
} from '../../types/study';
import {
  generateSyncRoomId,
  parseFirebaseConfig,
  resolveSessionMerge,
  shouldAcceptRemoteTimer,
} from '../syncConflict';

function createMemoryCloudAdapter(deviceId = 'win-cloud-test') {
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

  return { adapter, sessions, settings };
}

function makeSession(overrides: Partial<StudySession> = {}): StudySession {
  return {
    id: 'sess-1',
    name: 'OS Semaphores',
    subject: 'OS',
    date: '2026-12-12',
    startedAt: '2026-12-12T10:00:00.000Z',
    endedAt: '2026-12-12T11:00:00.000Z',
    rawMs: 60 * 60_000,
    subtractedMs: 0,
    totalMs: 60 * 60_000,
    note: '',
    createdAt: '2026-12-12T11:00:00.000Z',
    updatedAt: '2026-12-12T11:00:00.000Z',
    deletedAt: null,
    syncStatus: 'pending',
    deviceId: 'android-1',
    ...overrides,
  };
}

describe('Pure Sync Conflict Engine & Store Remote Merge', () => {
  let mem: ReturnType<typeof createMemoryCloudAdapter>;

  beforeEach(async () => {
    mem = createMemoryCloudAdapter('win-cloud-test');
    setPlatformAdapter(mem.adapter);
    clearSheetsSyncDebounce();
    useStudyStore.setState({
      activeTimer: createIdleTimerState('win-cloud-test', 2, 1_700_000_000_000),
      sessions: [],
      todaySessions: [],
      settings: {},
      deviceId: 'win-cloud-test',
      isHydrated: false,
      sheetsSyncStatus: 'unconfigured',
      lastSheetsSyncAt: null,
      lastSheetsSyncError: null,
      pendingSheetDates: [],
      cloudSyncStatus: 'unconfigured',
      cloudSyncError: null,
      lastCloudSyncAt: null,
    });
    await useStudyStore.getState().hydrate();
  });

  afterEach(() => {
    clearSheetsSyncDebounce();
    setPlatformAdapter(null);
  });

  test('1. shouldAcceptRemoteTimer handles timestamp, echo, version tie, and deterministic deviceId tiebreak', () => {
    const local: ActiveTimerState = {
      ...createIdleTimerState('win-1', 5, 1_700_000_100_000),
      status: 'running',
      startedAtEpochMs: 1_700_000_000_000,
    };

    // Newer timestamp wins
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, updatedAtEpochMs: local.updatedAtEpochMs + 1, version: 1, updatedByDeviceId: 'android-1' },
        'win-1',
      ),
    ).toBe(true);

    // Older timestamp rejected
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, updatedAtEpochMs: local.updatedAtEpochMs - 1, version: 99, updatedByDeviceId: 'android-1' },
        'win-1',
      ),
    ).toBe(false);

    // Same-device echo rejected when version <= local
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, updatedAtEpochMs: local.updatedAtEpochMs + 5000, version: 5, updatedByDeviceId: 'win-1' },
        'win-1',
      ),
    ).toBe(false);

    // Equal timestamp, higher version wins
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, version: 6, updatedByDeviceId: 'android-1' },
        'win-1',
      ),
    ).toBe(true);

    // Full tie (same timestamp + same version): deterministic deviceId comparison ('win-9' > 'win-1', 'android-1' < 'win-1')
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, version: 5, updatedByDeviceId: 'android-1' },
        'win-1',
      ),
    ).toBe(false);
    expect(
      shouldAcceptRemoteTimer(
        local,
        { ...local, version: 5, updatedByDeviceId: 'win-9' },
        'win-1',
      ),
    ).toBe(true);
  });

  test('2. resolveSessionMerge handles new docs, unknown tombstones, newer/older edits, and equal timestamps', () => {
    const remoteNew = makeSession();
    expect(resolveSessionMerge(undefined, remoteNew)).toBe('accept-remote');

    const remoteUnknownDeleted = makeSession({
      deletedAt: '2026-12-12T12:00:00.000Z',
    });
    expect(resolveSessionMerge(undefined, remoteUnknownDeleted)).toBe('noop');

    const local = makeSession({
      deviceId: 'win-1',
      updatedAt: '2026-12-12T11:30:00.000Z',
    });

    // Newer remote edit or tombstone accepted
    expect(
      resolveSessionMerge(
        local,
        makeSession({
          updatedAt: '2026-12-12T11:35:00.000Z',
          deletedAt: '2026-12-12T11:35:00.000Z',
        }),
      ),
    ).toBe('accept-remote');

    // Older remote edit rejected
    expect(
      resolveSessionMerge(
        local,
        makeSession({ updatedAt: '2026-12-12T11:15:00.000Z' }),
      ),
    ).toBe('keep-local');

    // Equal timestamp -> noop
    expect(
      resolveSessionMerge(
        local,
        makeSession({ updatedAt: '2026-12-12T11:30:00.000Z' }),
      ),
    ).toBe('noop');
  });

  test('3. parseFirebaseConfig parses JSON and JS Console snippets and rejects invalid inputs; generateSyncRoomId is 27 chars', () => {
    const validJson = JSON.stringify({
      apiKey: 'AIzaSyDemoKey',
      authDomain: 'lapwork-demo.firebaseapp.com',
      projectId: 'lapwork-demo',
      appId: '1:12345:web:abcdef',
    });
    expect(parseFirebaseConfig(validJson)).toEqual({
      apiKey: 'AIzaSyDemoKey',
      authDomain: 'lapwork-demo.firebaseapp.com',
      projectId: 'lapwork-demo',
      appId: '1:12345:web:abcdef',
    });

    const jsSnippet = `
      const firebaseConfig = {
        apiKey: "AIzaSySnippet",
        authDomain: 'lapwork-snippet.firebaseapp.com',
        projectId: "lapwork-snippet",
        storageBucket: "lapwork-snippet.appspot.com",
        messagingSenderId: "9999",
        appId: "1:9999:web:xyz",
      };
    `;
    const parsedSnippet = parseFirebaseConfig(jsSnippet);
    expect(parsedSnippet?.apiKey).toBe('AIzaSySnippet');
    expect(parsedSnippet?.projectId).toBe('lapwork-snippet');
    expect(parsedSnippet?.appId).toBe('1:9999:web:xyz');
    expect(parsedSnippet?.authDomain).toBe('lapwork-snippet.firebaseapp.com');

    expect(parseFirebaseConfig('{"apiKey":"only-one"}')).toBeNull();
    expect(parseFirebaseConfig('not valid config')).toBeNull();

    const roomId = generateSyncRoomId();
    expect(roomId).toMatch(/^lw-[A-Za-z0-9]{24}$/);
  });

  test('4. Store applyRemoteSessions merges remote session & tombstone without queuing duplicate Sheets sync', async () => {
    const remoteSession = makeSession({
      id: 'remote-s1',
      name: 'Android Study Session',
      subject: 'Algo',
      totalMs: 45 * 60_000,
      updatedAt: '2026-12-12T12:00:00.000Z',
    });

    const count1 = await useStudyStore
      .getState()
      .applyRemoteSessions([remoteSession]);
    expect(count1).toBe(1);
    expect(useStudyStore.getState().sessions).toHaveLength(1);
    expect(useStudyStore.getState().sessions[0].name).toBe(
      'Android Study Session',
    );
    expect(mem.sessions.get('remote-s1')?.totalMs).toBe(45 * 60_000);
    // Must NOT trigger duplicate Google Sheets queue
    expect(useStudyStore.getState().pendingSheetDates).toEqual([]);

    // Now receive a newer remote tombstone deleting remote-s1
    const remoteDeleted = makeSession({
      id: 'remote-s1',
      name: 'Android Study Session',
      subject: 'Algo',
      totalMs: 45 * 60_000,
      updatedAt: '2026-12-12T12:05:00.000Z',
      deletedAt: '2026-12-12T12:05:00.000Z',
    });

    const count2 = await useStudyStore
      .getState()
      .applyRemoteSessions([remoteDeleted]);
    expect(count2).toBe(1);
    expect(useStudyStore.getState().sessions).toHaveLength(0);
    // Tombstone preserved in adapter for future conflict resolution
    expect(mem.sessions.get('remote-s1')?.deletedAt).toBe(
      '2026-12-12T12:05:00.000Z',
    );
    expect(useStudyStore.getState().pendingSheetDates).toEqual([]);
  });
});
