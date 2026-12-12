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
  resetTtsSuppression,
  suppressVoiceForMs,
} from '../ttsService';
import { parseVoiceTranscript } from '../voiceCommandParser';
import { executeVoiceCommand } from '../voiceService';

function createMemoryVoiceAdapter(deviceId = 'win-voice-test') {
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

describe('Voice Command Parser & Executor', () => {
  let mem: ReturnType<typeof createMemoryVoiceAdapter>;

  beforeEach(async () => {
    mem = createMemoryVoiceAdapter('win-voice-test');
    setPlatformAdapter(mem.adapter);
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
    await useStudyStore.getState().hydrate();
  });

  afterEach(() => {
    resetTtsSuppression();
    clearSheetsSyncDebounce();
    setPlatformAdapter(null);
  });

  test('1. Wake-word gating rejects background lecture speech without wake word', () => {
    expect(
      parseVoiceTranscript("now let's pause and look at eigenvalues"),
    ).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: "now let's pause and look at eigenvalues",
    });

    expect(
      parseVoiceTranscript('subtract 60 minutes from the integral'),
    ).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'subtract 60 minutes from the integral',
    });

    expect(parseVoiceTranscript('start lecture 7B')).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'start lecture 7B',
    });

    // Custom wake word support & ASR slip tolerance on default "timer"
    expect(parseVoiceTranscript('tymer pause')).toEqual({ type: 'pause' });
    expect(parseVoiceTranscript('jarvis pause', 'jarvis')).toEqual({
      type: 'pause',
    });
    expect(parseVoiceTranscript('timer pause', 'jarvis')).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'timer pause',
    });
  });

  test('2. Start & Next commands normalize spoken lecture codes and GATE subjects', () => {
    expect(parseVoiceTranscript('Timer start 7B')).toEqual({
      type: 'start',
      lectureName: 'Lec 7B',
    });

    expect(parseVoiceTranscript('Timer start EM lecture 4A')).toEqual({
      type: 'start',
      lectureName: 'Lec 4A',
      subject: 'EM',
    });

    expect(parseVoiceTranscript('Timer next seven c')).toEqual({
      type: 'next',
      lectureName: 'Lec 7C',
    });

    expect(parseVoiceTranscript('Timer save and start DM 3B')).toEqual({
      type: 'next',
      lectureName: 'Lec 3B',
      subject: 'DM',
    });

    expect(parseVoiceTranscript('Timer start operating system 7 bee')).toEqual({
      type: 'start',
      lectureName: 'Lec 7B',
      subject: 'OS',
    });

    // Universal natural focus phrases & freeform topics
    expect(parseVoiceTranscript('Timer start deep work')).toEqual({
      type: 'start',
      lectureName: 'Deep Work',
      subject: 'Work',
    });

    expect(parseVoiceTranscript('Timer start coding')).toEqual({
      type: 'start',
      lectureName: 'Coding',
      subject: 'Code',
    });

    expect(parseVoiceTranscript('Timer next coding API sync')).toEqual({
      type: 'next',
      lectureName: 'Api sync',
      subject: 'Code',
    });

    expect(parseVoiceTranscript('Timer start system design')).toEqual({
      type: 'start',
      lectureName: 'System design',
    });

    // Added universal aliases: begin, session, today's total, save and next, custom tags
    expect(parseVoiceTranscript('Timer begin coding')).toEqual({
      type: 'start',
      lectureName: 'Coding',
      subject: 'Code',
    });

    expect(parseVoiceTranscript('Timer start session 7B')).toEqual({
      type: 'start',
      lectureName: 'Lec 7B',
    });

    expect(parseVoiceTranscript('Timer start session')).toEqual({
      type: 'start',
      lectureName: '',
    });

    expect(
      parseVoiceTranscript('Timer start Python', 'timer', [
        { code: 'Py', label: 'Python' },
      ]),
    ).toEqual({
      type: 'start',
      lectureName: 'Python',
      subject: 'Py',
    });

    expect(parseVoiceTranscript("Timer today's total")).toEqual({
      type: 'total',
    });

    expect(parseVoiceTranscript('Timer save and next 7B')).toEqual({
      type: 'next',
      lectureName: 'Lec 7B',
    });
  });

  test('3. Subtract commands parse spoken numbers, hours, half hours, and clamp 1..720', () => {
    expect(parseVoiceTranscript('Timer minus 60 minutes')).toEqual({
      type: 'subtract',
      minutes: 60,
    });
    expect(parseVoiceTranscript('Timer subtract 1 hour')).toEqual({
      type: 'subtract',
      minutes: 60,
    });
    expect(parseVoiceTranscript('Timer minus half an hour')).toEqual({
      type: 'subtract',
      minutes: 30,
    });
    expect(parseVoiceTranscript('Timer minus fifteen')).toEqual({
      type: 'subtract',
      minutes: 15,
    });
    expect(
      parseVoiceTranscript('Timer subtract one and a half hours'),
    ).toEqual({
      type: 'subtract',
      minutes: 90,
    });
    expect(parseVoiceTranscript('Timer deduct 900 minutes')).toEqual({
      type: 'subtract',
      minutes: 720,
    });
  });

  test('4. Pause, Resume, Save, and Total commands parse accurately', () => {
    expect(parseVoiceTranscript('Timer pause')).toEqual({ type: 'pause' });
    expect(parseVoiceTranscript('Timer resume')).toEqual({ type: 'resume' });
    expect(parseVoiceTranscript('Timer continue')).toEqual({ type: 'resume' });
    expect(parseVoiceTranscript('Timer save')).toEqual({ type: 'save' });
    expect(parseVoiceTranscript('Timer save and reset')).toEqual({
      type: 'save',
    });
    expect(parseVoiceTranscript('Timer total')).toEqual({ type: 'total' });
    expect(parseVoiceTranscript('Timer daily total')).toEqual({
      type: 'total',
    });
  });

  test('5. executeVoiceCommand integrates with useStudyStore and enforces TTS echo suppression', async () => {
    const t0 = Date.now() - 80 * 60_000;

    // 1) Start EM Lec 7B
    const startRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer start EM 7B'),
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true },
    );
    expect(startRes.executed).toBe(true);
    expect(startRes.feedbackText).toBe('Started Lec 7B');
    expect(useStudyStore.getState().activeTimer.subject).toBe('EM');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lec 7B');

    // Backdate startedAtEpochMs to simulate 80 minutes elapsed
    useStudyStore.setState((prev) => ({
      activeTimer: {
        ...prev.activeTimer,
        startedAtEpochMs: t0,
      },
    }));

    // 2) Echo suppression active -> must skip execution
    suppressVoiceForMs(2000, Date.now());
    const suppressedRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer pause'),
      useStudyStore.getState(),
      { ttsEnabled: false },
    );
    expect(suppressedRes.executed).toBe(false);
    expect(useStudyStore.getState().activeTimer.status).toBe('running');

    // Clear echo suppression and subtract 20 minutes -> ~60 minutes remaining
    resetTtsSuppression();
    const subRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer minus 20 minutes'),
      useStudyStore.getState(),
      { ttsEnabled: false },
    );
    expect(subRes.executed).toBe(true);
    expect(subRes.feedbackText).toContain('Subtracted 20 minutes');
    expect(useStudyStore.getState().activeTimer.subtractedMs).toBe(
      20 * 60_000,
    );

    // 3) Next lecture -> saves Lec 7B (60m net) and starts Lec 7C inheriting EM
    const nextRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer next 7C'),
      useStudyStore.getState(),
      { ttsEnabled: false },
    );
    expect(nextRes.executed).toBe(true);
    expect(useStudyStore.getState().sessions).toHaveLength(1);
    expect(useStudyStore.getState().sessions[0].name).toBe('Lec 7B');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lec 7C');
    expect(useStudyStore.getState().activeTimer.subject).toBe('EM');

    // Backdate Lec 7C by 35 minutes -> live total = 60m + 35m = 1 hour and 35 minutes
    useStudyStore.setState((prev) => ({
      activeTimer: {
        ...prev.activeTimer,
        startedAtEpochMs: Date.now() - 35 * 60_000,
      },
    }));

    const totalRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer total'),
      useStudyStore.getState(),
      { ttsEnabled: false },
    );
    expect(totalRes.executed).toBe(true);
    expect(totalRes.feedbackText).toBe(
      "Today's total is 1 hour and 35 minutes",
    );
  });
});
