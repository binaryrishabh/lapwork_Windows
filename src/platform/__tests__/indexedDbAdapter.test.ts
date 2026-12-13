import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  getPlatformAdapter,
  indexedDbAdapter,
  setPlatformAdapter,
  webFallbackAdapter,
} from '../index';
import { resetWebFallbackStorage } from '../webFallbackAdapter';
import {
  setAndroidBridgeForTesting,
  type AndroidVoiceEventPayload,
  type LapworkVoicePluginInterface,
} from '../../services/androidBridge';
import {
  resetTtsSuppression,
  speakFeedback,
} from '../../services/ttsService';
import { parseVoiceTranscript } from '../../services/voiceCommandParser';
import {
  executeVoiceCommand,
  getVoiceController,
} from '../../services/voiceService';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  useStudyStore,
} from '../../store/useStudyStore';
import type { StudySession } from '../../types/study';

describe('IndexedDB Adapter Fallback & Android Voice Bridge Routing', () => {
  beforeEach(async () => {
    resetWebFallbackStorage();
    setPlatformAdapter(null);
    setAndroidBridgeForTesting(null);
    clearSheetsSyncDebounce();
    resetTtsSuppression();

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
      cloudSyncStatus: 'unconfigured',
      cloudSyncError: null,
      lastCloudSyncAt: null,
      voiceStatus: 'off',
      voiceLocale: null,
      lastVoiceTranscript: null,
      lastVoiceConfidence: null,
      lastVoiceAction: null,
      voiceError: null,
      lastVoiceToast: null,
    });
  });

  afterEach(() => {
    resetWebFallbackStorage();
    setPlatformAdapter(null);
    setAndroidBridgeForTesting(null);
    clearSheetsSyncDebounce();
    resetTtsSuppression();
  });

  test('1. indexedDbAdapter gracefully falls back when indexedDB is unavailable', async () => {
    // In headless Bun test runtime, indexedDB is undefined -> getPlatformAdapter() selects webFallbackAdapter
    expect(getPlatformAdapter()).toBe(webFallbackAdapter);

    const session: StudySession = {
      id: 'idb-fallback-1',
      name: 'COA Pipelining',
      subject: 'COA',
      date: '2026-12-12',
      startedAt: '2026-12-12T10:00:00.000Z',
      endedAt: '2026-12-12T11:00:00.000Z',
      rawMs: 60 * 60_000,
      subtractedMs: 0,
      totalMs: 60 * 60_000,
      note: 'Hazard detection',
      createdAt: '2026-12-12T11:00:00.000Z',
      updatedAt: '2026-12-12T11:00:00.000Z',
      deletedAt: null,
      syncStatus: 'pending',
      deviceId: 'web-test',
    };

    await indexedDbAdapter.saveSession(session);
    const list = await indexedDbAdapter.getSessions();
    expect(list.some((s) => s.id === 'idb-fallback-1')).toBe(true);

    await indexedDbAdapter.updateSession('idb-fallback-1', {
      totalMs: 45 * 60_000,
      subtractedMs: 15 * 60_000,
    });
    const updated = (await indexedDbAdapter.getSessionsByDate('2026-12-12')).find(
      (s) => s.id === 'idb-fallback-1',
    );
    expect(updated?.totalMs).toBe(45 * 60_000);

    await indexedDbAdapter.markSessionsSynced(['idb-fallback-1']);
    const synced = (await indexedDbAdapter.getSessions()).find(
      (s) => s.id === 'idb-fallback-1',
    );
    expect(synced?.syncStatus).toBe('synced');

    await indexedDbAdapter.softDeleteSession('idb-fallback-1');
    expect(
      (await indexedDbAdapter.getSessions()).some(
        (s) => s.id === 'idb-fallback-1',
      ),
    ).toBe(false);
    const allIncDeleted = await indexedDbAdapter.getAllSessionsIncludingDeleted();
    expect(
      allIncDeleted.find((s) => s.id === 'idb-fallback-1')?.deletedAt,
    ).not.toBeNull();

    await indexedDbAdapter.setSetting('weekday_goal_hours', '6');
    const settings = await indexedDbAdapter.getSettings();
    expect(settings.weekday_goal_hours).toBe('6');

    const deviceId = await indexedDbAdapter.getDeviceId();
    expect(deviceId.length).toBeGreaterThan(4);
  });

  test('2. Android bridge routes LapworkVoicePlugin transcripts & TTS through shared parser/store', async () => {
    let listenerCb: ((ev: AndroidVoiceEventPayload) => void) | null = null;
    const spokenTexts: string[] = [];
    let startCalls = 0;
    let stopCalls = 0;

    const mockPlugin: LapworkVoicePluginInterface = {
      async startListening() {
        startCalls++;
        listenerCb?.({
          type: 'status',
          status: 'listening',
          locale: 'en-IN',
        });
      },
      async stopListening() {
        stopCalls++;
        listenerCb?.({
          type: 'status',
          status: 'off',
        });
      },
      async speak({ text }) {
        spokenTexts.push(text);
      },
      async updateTimerNotification() {},
      async addListener(_eventName, cb) {
        listenerCb = cb;
        return {
          async remove() {
            listenerCb = null;
          },
        };
      },
    };

    setAndroidBridgeForTesting({ isAndroid: true, plugin: mockPlugin });
    await useStudyStore.getState().hydrate();

    const controller = getVoiceController();
    const statuses: string[] = [];
    const transcripts: string[] = [];

    await controller.start('timer', (ev) => {
      if (ev.type === 'status' && ev.status) statuses.push(ev.status);
      if (ev.type === 'transcript' && ev.text) transcripts.push(ev.text);
    });

    expect(startCalls).toBe(1);
    expect(statuses).toContain('listening');

    // Simulate Android SpeechRecognizer emitting a command
    listenerCb?.({
      type: 'transcript',
      text: 'Timer start EM 7B',
      confidence: 0.92,
    });
    expect(transcripts).toEqual(['Timer start EM 7B']);

    const parsed = parseVoiceTranscript(transcripts[0], 'timer');
    const res = await executeVoiceCommand(parsed, useStudyStore.getState(), {
      ttsEnabled: true,
      ignoreEchoSuppression: true,
    });

    expect(res.executed).toBe(true);
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lec 7B');
    expect(useStudyStore.getState().activeTimer.subject).toBe('EM');
    expect(spokenTexts).toEqual(['Started Lec 7B']);

    // Direct TTS call also routes to Android plugin
    resetTtsSuppression();
    expect(speakFeedback('Subtracted 15 minutes', true)).toBe(true);
    expect(spokenTexts).toEqual(['Started Lec 7B', 'Subtracted 15 minutes']);

    await controller.stop();
    expect(stopCalls).toBe(1);
  });
});
