import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  computeDueStagingDates,
  computeNextScheduledPushIst,
  isValidAppsScriptWebhookUrl,
  sendStagingRequest,
  StagingSyncScheduler,
  type StagingPushLogRow,
} from '../../../electron/stagingSyncScheduler';
import { setPlatformAdapter } from '../../platform';
import {
  resetWebFallbackStorage,
  webFallbackAdapter,
} from '../../platform/webFallbackAdapter';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  useStudyStore,
} from '../../store/useStudyStore';
import {
  buildGateStagingPayload,
  extractItemNo,
  formatDateIST,
  formatLockedTimestampIST,
  formatTimeHHMMIST,
  inferItemType,
  inferNotesDone,
  inferStatus,
  mapSubjectToMasterTrackerName,
} from '../gateStagingPayload';

describe('GATE CSE Auto-Log (Raw) staging payload & 23:55 IST scheduler', () => {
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
      pendingSheetDates: [],
      lastDiscardUndo: null,
      undoVault: [],
      autoPausedNotice: null,
      voiceStatus: 'off',
      voiceWakeStage: 'off',
    });
  };

  beforeEach(resetState);
  afterEach(resetState);

  test('maps all 13 GATE CSE codes to exact Master Tracker names and preserves others trimmed', () => {
    expect(mapSubjectToMasterTrackerName('EM')).toBe('Engineering Mathematics');
    expect(mapSubjectToMasterTrackerName('DM')).toBe('Discrete Mathematics');
    expect(mapSubjectToMasterTrackerName('GA')).toBe('General Aptitude');
    expect(mapSubjectToMasterTrackerName('C')).toBe('C Programming');
    expect(mapSubjectToMasterTrackerName('DL')).toBe('Digital Logic');
    expect(mapSubjectToMasterTrackerName('DS')).toBe('Data Structures');
    expect(mapSubjectToMasterTrackerName('Algo')).toBe('Algorithms');
    expect(mapSubjectToMasterTrackerName('ALGO')).toBe('Algorithms');
    expect(mapSubjectToMasterTrackerName('TOC')).toBe('Theory of Computation');
    expect(mapSubjectToMasterTrackerName('COA')).toBe(
      'Computer Organization & Architecture',
    );
    expect(mapSubjectToMasterTrackerName('CD')).toBe('Compiler Design');
    expect(mapSubjectToMasterTrackerName('OS')).toBe('Operating System');
    expect(mapSubjectToMasterTrackerName('DBMS')).toBe(
      'Database Management Systems (DBMS)',
    );
    expect(mapSubjectToMasterTrackerName('CN')).toBe('Computer Networks');
    expect(mapSubjectToMasterTrackerName('  Deep Work  ')).toBe('Deep Work');
  });

  test('converts timestamps strictly in IST (Asia/Kolkata UTC+05:30) regardless of OS timezone', () => {
    expect(formatDateIST('2026-12-13T18:24:00Z')).toBe('2026-12-13');
    expect(formatTimeHHMMIST('2026-12-13T18:24:00Z')).toBe('23:54');

    expect(formatDateIST('2026-12-13T18:35:00Z')).toBe('2026-12-14');
    expect(formatTimeHHMMIST('2026-12-13T18:35:00Z')).toBe('00:05');

    expect(formatLockedTimestampIST(Date.parse('2026-12-13T18:25:02Z'))).toBe(
      '2026-12-13 23:55:02 IST',
    );
  });

  test('infers itemType, status, notesDone, and optional leading itemNo cleanly', () => {
    expect(extractItemNo('#38 Paging & Segmentation')).toBe('38');
    expect(extractItemNo('Item 42 Virtual Memory')).toBe('42');
    expect(extractItemNo('Lec 7B Virtual Memory')).toBe('');

    expect(inferItemType({ name: 'Annotated Notes Lec 4', note: '' })).toBe(
      'Annotated Notes',
    );
    expect(inferItemType({ name: 'Scheduling PYQ Practice', note: '' })).toBe(
      'PYQ',
    );
    expect(inferItemType({ name: 'Evening DPP Quiz', note: '' })).toBe('HW');
    expect(inferItemType({ name: 'Revise Deadlocks', note: '' })).toBe(
      'Revision',
    );
    expect(inferItemType({ name: 'Lec 12 Semaphore', note: '' })).toBe('Lecture');
    expect(
      inferItemType({ name: 'Lec 12', itemType: 'PYQ' }),
    ).toBe('PYQ');

    expect(inferStatus({ name: 'Lec 12 (In Progress)', note: '' })).toBe(
      'In Progress',
    );
    expect(inferStatus({ name: 'Lec 12', note: 'partial watch' })).toBe(
      'In Progress',
    );
    expect(inferStatus({ name: 'Lec 12', note: '' })).toBe('Done');

    expect(inferNotesDone({}, 'Annotated Notes')).toBe('Yes');
    expect(inferNotesDone({}, 'Lecture')).toBe('No');
    expect(inferNotesDone({ notesDone: true }, 'Lecture')).toBe('Yes');
    expect(inferNotesDone({ notesDone: false }, 'Annotated Notes')).toBe('No');
  });

  test('buildGateStagingPayload formats exact 14-col Session_Logs & 11-col Daily_Summary, ignores running sessions, and avoids NaN ratios', () => {
    const payload = buildGateStagingPayload({
      targetDateIst: '2026-12-13',
      activeSessionRunning: true,
      lockedAtMs: Date.parse('2026-12-13T18:25:02Z'),
      secret: 'top-secret',
      sessions: [
        // Out of chronological order -> should be sorted earliest start first
        {
          id: 's2',
          name: 'Annotated Notes Module 2',
          subject: 'DBMS',
          chapter: 'SQL & Indexing',
          startedAt: '2026-12-13T15:30:00Z', // 21:00 IST
          endedAt: '2026-12-13T16:30:00Z', // 22:00 IST
          totalMs: 60 * 60_000,
          subtractedSeconds: 45, // e.g., 45s camera presence auto-pause
          videoDurationSeconds: null,
        },
        {
          id: 's1',
          name: '#38 Process Synchronization Lec 7B',
          subject: 'OS',
          chapter: 'Concurrency',
          startedAt: '2026-12-13T08:30:00Z', // 14:00 IST
          endedAt: '2026-12-13T10:30:00Z', // 16:00 IST
          totalMs: 90 * 60_000,
          subtractedSeconds: 900, // 15m manual subtract
          videoDurationSeconds: 5400, // 90m video
        },
        // Next IST day (00:05 IST on 2026-12-14) -> must be excluded
        {
          id: 's-next-day',
          name: 'Late night lec',
          subject: 'CN',
          startedAt: '2026-12-13T18:10:00Z',
          endedAt: '2026-12-13T18:35:00Z',
          totalMs: 25 * 60_000,
          subtractedSeconds: 0,
        },
        // Deleted session -> must be excluded
        {
          id: 's-deleted',
          name: 'Deleted lec',
          subject: 'OS',
          startedAt: '2026-12-13T11:00:00Z',
          endedAt: '2026-12-13T12:00:00Z',
          totalMs: 60 * 60_000,
          deletedAt: '2026-12-13T12:01:00Z',
        },
      ],
    });

    expect(payload.action).toBe('push_staging_day');
    expect(payload.secret).toBe('top-secret');
    expect(payload.targetDateIst).toBe('2026-12-13');
    expect(payload.sessions).toHaveLength(2);

    // Chronological row 1: OS #38
    expect(payload.sessions[0]).toEqual({
      date: '2026-12-13',
      subject: 'Operating System',
      module: 'Concurrency',
      itemNo: '38',
      itemTitle: '#38 Process Synchronization Lec 7B',
      itemType: 'Lecture',
      status: 'Done',
      videoDurationMin: 90,
      actualStudyMin: 90,
      subtractedMin: 15,
      startTimeIst: '14:00',
      endTimeIst: '16:00',
      notesDone: 'No',
      syncedToMaster: false,
    });

    // Chronological row 2: DBMS Annotated Notes
    expect(payload.sessions[1]).toEqual({
      date: '2026-12-13',
      subject: 'Database Management Systems (DBMS)',
      module: 'SQL & Indexing',
      itemNo: '',
      itemTitle: 'Annotated Notes Module 2',
      itemType: 'Annotated Notes',
      status: 'Done',
      videoDurationMin: '',
      actualStudyMin: 60,
      subtractedMin: 0.75,
      startTimeIst: '21:00',
      endTimeIst: '22:00',
      notesDone: 'Yes',
      syncedToMaster: false,
    });

    expect(payload.dailySummary).toEqual({
      date: '2026-12-13',
      totalNetHours: 2.5,
      totalRawVideoHours: 1.5,
      studyToVideoRatio: 1.67,
      lecturesCompleted: 1,
      firstStartIst: '14:00',
      lastStopIst: '22:00',
      totalSubtractedMin: 15.75,
      lockedAtIst: '2026-12-13 23:55:02 IST',
      syncedToMaster: false,
      notes: 'Auto-pushed 2 saved sessions at 23:55 IST; 1 active session left running',
    });

    // Zero video duration must never produce NaN/Infinity
    const zeroVidPayload = buildGateStagingPayload({
      targetDateIst: '2026-12-13',
      activeSessionRunning: false,
      sessions: [
        {
          id: 'z1',
          name: 'Reading notes',
          subject: 'EM',
          startedAt: '2026-12-13T05:00:00Z',
          endedAt: '2026-12-13T05:30:00Z',
          totalMs: 30 * 60_000,
          subtractedSeconds: 0,
          videoDurationSeconds: 0,
        },
      ],
    });
    expect(zeroVidPayload.dailySummary.studyToVideoRatio).toBe('');
    expect(zeroVidPayload.dailySummary.syncedToMaster).toBe(false);
  });

  test('computeDueStagingDates respects 23:54 vs 23:55 IST cutoff, sleep catch-up, and already-succeeded dates', () => {
    const validUrl =
      'https://script.google.com/macros/s/AKfycbxTestDeployment123/exec';
    expect(isValidAppsScriptWebhookUrl(validUrl)).toBe(true);
    expect(isValidAppsScriptWebhookUrl('https://evil.com/exec')).toBe(false);

    const sessionCountsByDate = {
      '2026-12-12': 2,
      '2026-12-13': 3,
    };

    // 23:54 IST on 2026-12-13: today is NOT due yet; missed 2026-12-12 IS caught up
    expect(
      computeDueStagingDates({
        enabled: true,
        webhookUrl: validUrl,
        pushTimeIst: '23:55',
        pushEmptyDays: false,
        nowMs: Date.parse('2026-12-13T18:24:00Z'),
        logsByDate: {},
        sessionCountsByDate,
      }),
    ).toEqual(['2026-12-12']);

    // 23:55 IST on 2026-12-13 with 2026-12-12 already succeeded -> fires today!
    expect(
      computeDueStagingDates({
        enabled: true,
        webhookUrl: validUrl,
        pushTimeIst: '23:55',
        pushEmptyDays: false,
        nowMs: Date.parse('2026-12-13T18:25:00Z'),
        logsByDate: {
          '2026-12-12': { date: '2026-12-12', status: 'success' },
        },
        sessionCountsByDate,
      }),
    ).toEqual(['2026-12-13']);

    // Laptop slept through 23:55 and wakes at 08:00 IST next morning (2026-12-14T02:30:00Z)
    expect(
      computeDueStagingDates({
        enabled: true,
        webhookUrl: validUrl,
        pushTimeIst: '23:55',
        pushEmptyDays: false,
        nowMs: Date.parse('2026-12-14T02:30:00Z'),
        logsByDate: {
          '2026-12-12': { date: '2026-12-12', status: 'success' },
        },
        sessionCountsByDate,
      }),
    ).toEqual(['2026-12-13']);

    // Already succeeded dates are skipped cleanly
    expect(
      computeDueStagingDates({
        enabled: true,
        webhookUrl: validUrl,
        pushTimeIst: '23:55',
        pushEmptyDays: false,
        nowMs: Date.parse('2026-12-13T18:25:00Z'),
        logsByDate: {
          '2026-12-12': { date: '2026-12-12', status: 'success' },
          '2026-12-13': { date: '2026-12-13', status: 'success' },
        },
        sessionCountsByDate,
      }),
    ).toEqual([]);
  });

  test('sendStagingRequest surfaces clear HTML error and StagingSyncScheduler leaves running timer untouched', async () => {
    const validUrl =
      'https://script.google.com/macros/s/AKfycbxTestDeployment123/exec';
    const htmlRes = await sendStagingRequest(
      validUrl,
      { action: 'ping' },
      async () =>
        new Response('<!DOCTYPE html><html>Sign in</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );
    expect(htmlRes.ok).toBe(false);
    expect(htmlRes.error).toContain("deployed as 'Anyone'");

    const settingsMap = new Map<string, string>([
      ['staging_sync_enabled', 'true'],
      ['staging_webhook_url', validUrl],
      ['staging_push_time_ist', '23:55'],
    ]);
    const logsMap = new Map<string, StagingPushLogRow>();
    const postedBodies: any[] = [];

    const scheduler = new StagingSyncScheduler({
      getSetting: (k) => settingsMap.get(k) ?? null,
      setSetting: (k, v) => {
        settingsMap.set(k, v);
      },
      deleteSetting: (k) => {
        settingsMap.delete(k);
      },
      getAllSessions: () => [
        {
          id: 'saved-1',
          name: 'Lec 14 Virtual Memory',
          subject: 'OS',
          startedAt: '2026-12-13T14:00:00Z',
          endedAt: '2026-12-13T15:00:00Z',
          totalMs: 60 * 60_000,
          subtractedSeconds: 120,
        },
      ],
      getActiveSessionRunning: () => true,
      getPushLogs: () => Array.from(logsMap.values()),
      upsertPushLog: (entry) => {
        logsMap.set(entry.date, entry);
      },
      fetchImpl: async (_url, init) => {
        postedBodies.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true, pong: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const pingRes = await scheduler.testConnection();
    expect(pingRes).toEqual({ ok: true, pong: true });

    const autoDates = await scheduler.runTick(
      'interval',
      Date.parse('2026-12-13T18:25:00Z'),
    );
    expect(autoDates).toEqual(['2026-12-13']);
    expect(postedBodies[1]?.sessions).toHaveLength(1);
    expect(postedBodies[1]?.dailySummary?.notes).toContain(
      '1 active session left running',
    );
    expect(logsMap.get('2026-12-13')?.status).toBe('success');
  });

  test('useStudyStore tracks subtractedSeconds across camera auto-pause, manual subtract, save, undo, and resumeLastSession', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();

    const t0 = Date.now() - 2_000_000;
    await useStudyStore.getState().start('Lec 8 Synchronization', 'OS', t0);
    await useStudyStore.getState().setActiveChapter('Concurrency', t0 + 1000);

    // 1. Subtract 5m manually (-300s) + simulate 45s presence auto-pause subtraction
    await useStudyStore.getState().subtractActiveTime(5, t0 + 900_000);
    await useStudyStore.getState().adjustActiveTimerByMs(-45_000, t0 + 950_000);
    // Adding +2m forgotten time must NOT decrement subtractedSeconds
    await useStudyStore.getState().adjustActiveTimerByMs(120_000, t0 + 960_000);
    expect(useStudyStore.getState().activeTimer.subtractedSeconds).toBe(345);

    // 2. Discard & 15s Undo must preserve subtractedSeconds
    await useStudyStore.getState().discardWithUndo(t0 + 970_000);
    const undone = await useStudyStore.getState().undoLastDiscard(t0 + 975_000);
    expect(undone).toBe(true);
    expect(useStudyStore.getState().activeTimer.subtractedSeconds).toBe(345);

    // 3. Save session & verify subtractedSeconds + itemType/notesDone edits persist
    const saved = await useStudyStore.getState().saveAndReset(t0 + 1_000_000);
    expect(saved?.subtractedSeconds).toBe(345);

    await useStudyStore.getState().editSavedSession(saved!.id, {
      itemType: 'PYQ',
      notesDone: true,
    });
    const updated = useStudyStore
      .getState()
      .sessions.find((s) => s.id === saved!.id);
    expect(updated?.itemType).toBe('PYQ');
    expect(updated?.notesDone).toBe(true);
    expect(updated?.subtractedSeconds).toBe(345);

    // 4. resumeLastSession restores subtractedSeconds, itemType, notesDone onto activeTimer
    const resumed = await useStudyStore
      .getState()
      .resumeLastSession(t0 + 1_050_000);
    expect(resumed.ok).toBe(true);
    expect(useStudyStore.getState().activeTimer.subtractedSeconds).toBe(345);
    expect(useStudyStore.getState().activeTimer.itemType).toBe('PYQ');
    expect(useStudyStore.getState().activeTimer.notesDone).toBe(true);

    await useStudyStore.getState().resetTimer();
  });

  test('manual mid-day push before 23:55 IST records manual_partial and keeps tonight 23:55 IST auto-push active', async () => {
    const validUrl =
      'https://script.google.com/macros/s/AKfycbxTestDeployment123/exec';
    const settingsMap = new Map<string, string>([
      ['staging_sync_enabled', 'true'],
      ['staging_webhook_url', validUrl],
      ['staging_push_time_ist', '23:55'],
    ]);
    const logsMap = new Map<string, StagingPushLogRow>();
    const sessionsList: any[] = [];

    const scheduler = new StagingSyncScheduler({
      getSetting: (k) => settingsMap.get(k) ?? null,
      setSetting: (k, v) => {
        settingsMap.set(k, v);
      },
      deleteSetting: (k) => {
        settingsMap.delete(k);
      },
      getAllSessions: () => sessionsList,
      getActiveSessionRunning: () => false,
      getPushLogs: () => Array.from(logsMap.values()),
      upsertPushLog: (entry) => {
        logsMap.set(entry.date, entry);
      },
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });

    // 1. User manually clicks "Push Today Now" at 16:33 IST (11:03Z) with 0 saved sessions
    const midDayMs = Date.parse('2026-12-13T11:03:00Z');
    const manualRes = await scheduler.pushDate('2026-12-13', {
      isAuto: false,
      nowMs: midDayMs,
    });
    expect(manualRes.ok).toBe(true);
    expect(logsMap.get('2026-12-13')?.status).toBe('manual_partial');

    const midDayStatus = scheduler.getStatus(midDayMs);
    expect(midDayStatus.lastPushedDate).toBe('2026-12-13');
    expect(midDayStatus.nextScheduledPushIst).toBe('2026-12-13 23:55 IST');

    // Pure helpers also agree: still due at 23:55 IST
    expect(
      computeNextScheduledPushIst({
        enabled: true,
        webhookUrl: validUrl,
        pushTimeIst: '23:55',
        nowMs: midDayMs,
        logsByDate: { '2026-12-13': logsMap.get('2026-12-13') },
      }),
    ).toBe('2026-12-13 23:55 IST');

    // 2. Evening sessions are logged, and at 23:55 IST (18:25Z) auto-push MUST still fire & finalize to 'success'
    sessionsList.push({
      id: 'evening-1',
      name: 'Lec 15 Synchronization',
      subject: 'OS',
      startedAt: '2026-12-13T12:00:00Z',
      endedAt: '2026-12-13T14:00:00Z',
      totalMs: 120 * 60_000,
      subtractedSeconds: 0,
    });
    const nightMs = Date.parse('2026-12-13T18:25:00Z');
    const due = computeDueStagingDates({
      enabled: true,
      webhookUrl: validUrl,
      pushTimeIst: '23:55',
      pushEmptyDays: false,
      nowMs: nightMs,
      logsByDate: { '2026-12-13': logsMap.get('2026-12-13') },
      sessionCountsByDate: { '2026-12-13': 1 },
    });
    expect(due).toEqual(['2026-12-13']);

    const pushed = await scheduler.runTick('interval', nightMs);
    expect(pushed).toEqual(['2026-12-13']);
    expect(logsMap.get('2026-12-13')?.status).toBe('success');
    expect(scheduler.getStatus(nightMs).nextScheduledPushIst).toBe(
      '2026-12-14 23:55 IST',
    );
  });

  test('staging secret persists encrypted via DPAPI/safeStorage, status reports hasSecret: true, URL/time saves never clobber it, and testConnection sends decrypted secret', async () => {
    const dbSettings = new Map<string, string>();
    const sentBodies: Array<Record<string, any>> = [];
    const validUrl =
      'https://script.google.com/macros/s/AKfycbwslZxUiY75RR_test/exec';
    dbSettings.set('staging_sync_enabled', 'true');
    dbSettings.set('staging_webhook_url', validUrl);
    dbSettings.set('staging_push_time_ist', '23:55');

    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) =>
        Buffer.from(`dpapi:${plain}`, 'utf8'),
      decryptString: (cipher: Buffer) => {
        const s = cipher.toString('utf8');
        return s.startsWith('dpapi:') ? s.slice(6) : '';
      },
    };

    const makeScheduler = () =>
      new StagingSyncScheduler({
        getSetting: (k) => dbSettings.get(k) ?? null,
        setSetting: (k, v) => {
          dbSettings.set(k, v);
        },
        deleteSetting: (k) => {
          dbSettings.delete(k);
        },
        getAllSessions: () => [],
        getActiveSessionRunning: () => false,
        getPushLogs: () => [],
        upsertPushLog: () => {},
        safeStorage: mockSafeStorage,
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body || '{}'));
          sentBodies.push(parsed);
          return new Response(
            JSON.stringify({
              ok: parsed.secret === 'LAPWORK_SUPER_SECRET',
              pong: parsed.secret === 'LAPWORK_SUPER_SECRET',
              error:
                parsed.secret === 'LAPWORK_SUPER_SECRET'
                  ? undefined
                  : 'UNAUTHORIZED',
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        },
      });

    const scheduler = makeScheduler();
    expect(scheduler.hasSecret()).toBe(false);
    expect(scheduler.getStatus().hasSecret).toBe(false);

    const saved = scheduler.saveSecret('  LAPWORK_SUPER_SECRET  ');
    expect(saved).toEqual({ ok: true, hasSecret: true });
    expect(dbSettings.get('staging_webhook_secret')?.startsWith('enc:')).toBe(
      true,
    );
    expect(scheduler.hasSecret()).toBe(true);
    expect(scheduler.getStatus().hasSecret).toBe(true);

    // Updating webhook URL, push time, or enabled toggle must NEVER clear the saved secret
    dbSettings.set('staging_webhook_url', `${validUrl}?v=2`.replace('?v=2', ''));
    dbSettings.set('staging_push_time_ist', '23:45');
    scheduler.resetBackoff();

    // Simulate app restart (new StagingSyncScheduler instance reading SQLite)
    const restarted = makeScheduler();
    expect(restarted.hasSecret()).toBe(true);
    expect(restarted.getStatus().hasSecret).toBe(true);

    const testRes = await restarted.testConnection();
    expect(testRes).toEqual({ ok: true, pong: true });
    expect(sentBodies[0]?.action).toBe('ping');
    expect(sentBodies[0]?.secret).toBe('LAPWORK_SUPER_SECRET');
  });
});
