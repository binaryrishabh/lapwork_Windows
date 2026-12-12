import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  getVoiceAwakeDurationMs,
  isCleanPartialWake,
  useStudyStore,
} from '../../store/useStudyStore';
import type {
  ActiveTimerState,
  SessionUpdatePatch,
  StudySession,
} from '../../types/study';
import {
  isSpeaking,
  resetTtsSuppression,
  speakFeedback,
  suppressVoiceForMs,
} from '../ttsService';
import {
  parseBareCommand,
  parseVoiceTranscript,
} from '../voiceCommandParser';
import { executeVoiceCommand } from '../voiceService';
import {
  buildVoskGrammar,
  computeAdaptiveSpeechThreshold,
  getSensitivityGain,
  SILENCE_HANG_MS,
  stripVoskUnknownTokens,
} from '../voskVoiceEngine';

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
      voiceWakeStage: 'off',
      voiceLocale: null,
      voiceMicLevel: 0,
      voicePartialTranscript: null,
      voiceModelProgress: null,
      voiceModelStatus: null,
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

    // Background lecture speech & leading filler boundary checks
    expect(
      parseVoiceTranscript(
        'the timer interrupts the CPU every 10 milliseconds',
      ),
    ).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'the timer interrupts the CPU every 10 milliseconds',
    });

    expect(parseVoiceTranscript("now let's pause here")).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: "now let's pause here",
    });

    expect(parseVoiceTranscript('okay timer pause')).toEqual({
      type: 'pause',
    });

    expect(parseVoiceTranscript('uh timer start 7B')).toEqual({
      type: 'start',
      lectureName: 'Lec 7B',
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

    // Freeform topic names supported seamlessly by continuous Vosk ASR
    expect(parseVoiceTranscript('Timer start graphs')).toEqual({
      type: 'start',
      lectureName: 'Graphs',
    });

    expect(parseVoiceTranscript('Timer start dynamic programming')).toEqual({
      type: 'start',
      lectureName: 'Dynamic programming',
    });

    expect(parseVoiceTranscript('Timer next mock test 2')).toEqual({
      type: 'next',
      lectureName: 'Mock test 2',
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

  test('6. ttsService safety timeout clears speakingNow even if speechSynthesis never fires onend/onerror', async () => {
    const g = globalThis as any;
    const prevWindow = g.window;
    const prevUtterance = g.SpeechSynthesisUtterance;

    class MockUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    g.SpeechSynthesisUtterance = MockUtterance;
    g.window = {
      ...(prevWindow || {}),
      speechSynthesis: {
        cancel() {},
        speak(_utt: MockUtterance) {
          // Intentionally never invoke onend/onerror to simulate hung Chromium TTS
        },
      },
    };

    try {
      resetTtsSuppression();
      const pastEpochMs = Date.now() - 10_000;
      const spoke = speakFeedback('Started Graphs', true, pastEpochMs, 20);
      expect(spoke).toBe(true);
      expect(isSpeaking(Date.now())).toBe(true);

      await new Promise((r) => setTimeout(r, 45));
      expect(isSpeaking(Date.now())).toBe(false);
    } finally {
      resetTtsSuppression();
      if (prevWindow === undefined) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
      if (prevUtterance === undefined) {
        delete g.SpeechSynthesisUtterance;
      } else {
        g.SpeechSynthesisUtterance = prevUtterance;
      }
    }
  });

  test('7. Android/natural voice phrases, negative numbers, stop/end, and background rejection parse cleanly', async () => {
    expect(parseVoiceTranscript('timer stop')).toEqual({ type: 'save' });
    expect(parseVoiceTranscript('Timer end')).toEqual({ type: 'save' });
    expect(parseVoiceTranscript('Timer -5 minutes')).toEqual({
      type: 'subtract',
      minutes: 5,
    });
    expect(parseVoiceTranscript('Timer, pause now')).toEqual({ type: 'pause' });
    expect(parseVoiceTranscript('Timer save session')).toEqual({
      type: 'save',
    });
    expect(parseVoiceTranscript('Timer resume please')).toEqual({
      type: 'resume',
    });
    expect(parseVoiceTranscript('Timer check status')).toEqual({
      type: 'total',
    });
    expect(parseVoiceTranscript("Timer's pause")).toEqual({ type: 'pause' });
    expect(parseVoiceTranscript('okay timer minus 10 minutes')).toEqual({
      type: 'subtract',
      minutes: 10,
    });

    const lecture = parseVoiceTranscript(
      'the timer interrupts the CPU every 10 milliseconds',
    );
    expect(lecture.type).toBe('ignored');
    if (lecture.type === 'ignored') {
      expect(lecture.reason).toBe('no-wake-word');
    }

    // Verify unrecognized explicit wake command sets lastVoiceAction hint
    resetTtsSuppression();
    await useStudyStore
      .getState()
      .processVoiceTranscript('Timer frobnicate xyz', {
        ignoreEchoSuppression: true,
      });
    expect(useStudyStore.getState().lastVoiceAction).toBe(
      'Unrecognized: "Timer frobnicate xyz"',
    );
  });

  test('8. buildVoskGrammar and stripVoskUnknownTokens sanitize grammar and transcripts', () => {
    const rawJson = buildVoskGrammar('Timer', [
      { code: 'ML-101', label: 'Machine Learning', colorToken: 'subject-em' },
    ]);
    const list = JSON.parse(rawJson) as string[];
    expect(Array.isArray(list)).toBe(true);
    expect(list[list.length - 1]).toBe('[unk]');
    expect(list).toContain('timer');
    expect(list).toContain('pause');
    expect(list).toContain('stop');
    expect(list).toContain('fifteen');
    expect(list).toContain('machine learning');
    expect(list).toContain('deep');
    expect(list).toContain('work');

    for (const item of list.slice(0, -1)) {
      expect(item).toMatch(/^[a-z]+(?: [a-z]+)*$/);
    }

    expect(stripVoskUnknownTokens('[unk] timer [unk] pause <unk>')).toBe(
      'timer pause',
    );
    expect(stripVoskUnknownTokens('  [unk]   <unk>  ')).toBe('');
    expect(list).toContain('plus');
    expect(list).toContain('add');
  });

  test('9. Plus / add time voice commands parse and credit active/idle timers accurately', async () => {
    expect(parseVoiceTranscript('Timer plus 10 minutes')).toEqual({
      type: 'add',
      minutes: 10,
    });
    expect(parseVoiceTranscript('Timer add 15')).toEqual({
      type: 'add',
      minutes: 15,
    });
    expect(parseVoiceTranscript('Timer add 15 minutes')).toEqual({
      type: 'add',
      minutes: 15,
    });
    expect(parseVoiceTranscript('Timer plus five')).toEqual({
      type: 'add',
      minutes: 5,
    });
    expect(parseVoiceTranscript('Timer +5 minutes')).toEqual({
      type: 'add',
      minutes: 5,
    });
    expect(parseVoiceTranscript('okay timer plus 20 minutes')).toEqual({
      type: 'add',
      minutes: 20,
    });

    resetTtsSuppression();
    const idleRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer plus 10 minutes'),
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true },
    );
    expect(idleRes.executed).toBe(true);
    expect(idleRes.feedbackText).toBe('Started session with 10 minutes added');
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(useStudyStore.getState().activeTimer.subtractedMs).toBe(
      -10 * 60_000,
    );

    const activeRes = await executeVoiceCommand(
      parseVoiceTranscript('Timer add 5 minutes'),
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true },
    );
    expect(activeRes.executed).toBe(true);
    expect(activeRes.feedbackText).toContain('Added 5 minutes');
    expect(useStudyStore.getState().activeTimer.subtractedMs).toBe(
      -15 * 60_000,
    );
  });

  test('10. Two-step Standby -> Awake -> Command flow, bare wake detection, and window/mic commands work accurately', async () => {
    // 1) Bare wake detection
    expect(parseVoiceTranscript('timer')).toEqual({ type: 'wake' });
    expect(parseVoiceTranscript('hey timer')).toEqual({ type: 'wake' });
    expect(parseVoiceTranscript('okay timer')).toEqual({ type: 'wake' });

    // 2) Background speech rejected when allowWithoutWakeWord is false
    expect(
      parseVoiceTranscript('pause', 'timer', undefined, {
        allowWithoutWakeWord: false,
      }),
    ).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'pause',
    });

    // 3) Bare commands work when allowWithoutWakeWord is true (Awake mode)
    expect(
      parseVoiceTranscript('start 7b', 'timer', undefined, {
        allowWithoutWakeWord: true,
      }),
    ).toEqual({
      type: 'start',
      lectureName: 'Lec 7B',
    });
    expect(parseBareCommand('pause')).toEqual({ type: 'pause' });
    expect(parseBareCommand('plus 10 minutes')).toEqual({
      type: 'add',
      minutes: 10,
    });
    expect(parseBareCommand('minus 5')).toEqual({
      type: 'subtract',
      minutes: 5,
    });
    expect(parseBareCommand('open window')).toEqual({ type: 'open_window' });
    expect(parseBareCommand('hide')).toEqual({ type: 'hide_window' });
    expect(parseBareCommand('mic off')).toEqual({ type: 'mic_off' });

    // 4) One-shot window/mic commands in Standby
    expect(parseVoiceTranscript('timer open')).toEqual({
      type: 'open_window',
    });
    expect(parseVoiceTranscript('timer hide')).toEqual({
      type: 'hide_window',
    });
    expect(parseVoiceTranscript('timer mic off')).toEqual({
      type: 'mic_off',
    });

    // 5) Vosk focused grammar contains window/mic/sleep/standby tokens & snappy hang-time
    const grammarList = JSON.parse(buildVoskGrammar('Timer')) as string[];
    expect(grammarList).toContain('open');
    expect(grammarList).toContain('hide');
    expect(grammarList).toContain('window');
    expect(grammarList).toContain('mic');
    expect(grammarList).toContain('sleep');
    expect(grammarList).toContain('standby');
    expect(SILENCE_HANG_MS).toBe(650);
    expect(getSensitivityGain('normal')).toBe(1.4);
    expect(getSensitivityGain('high')).toBe(2.0);
    expect(getSensitivityGain('max')).toBe(2.8);
    expect(computeAdaptiveSpeechThreshold(0.001)).toBe(0.0026);
    expect(
      Math.abs(computeAdaptiveSpeechThreshold(0.004) - 0.0074),
    ).toBeLessThan(1e-6);

    expect(isCleanPartialWake('timer')).toBe(true);
    expect(isCleanPartialWake('hey timer')).toBe(true);
    expect(isCleanPartialWake('timer start 7b')).toBe(false);
    expect(parseBareCommand('sleep')).toEqual({ type: 'sleep_voice' });
    expect(parseBareCommand('standby')).toEqual({ type: 'sleep_voice' });
    expect(parseVoiceTranscript('timer go to sleep')).toEqual({
      type: 'sleep_voice',
    });
    expect(getVoiceAwakeDurationMs({})).toBe(60_000);
    expect(getVoiceAwakeDurationMs({ voice_awake_seconds: '0' })).toBe(0);
    expect(getVoiceAwakeDurationMs({ voice_awake_seconds: '180' })).toBe(180_000);

    // 6) End-to-end store rolling Awake flow: Standby ignores chatter, "Timer" wakes -> multi-commands keep 'awake' -> "sleep" returns to 'standby' -> "mic off" stops cleanly
    await useStudyStore
      .getState()
      .setSetting('voice_tts_enabled', 'false');
    await useStudyStore
      .getState()
      .setSetting('voice_auto_listen', 'true');
    await useStudyStore
      .getState()
      .setSetting('voice_awake_seconds', '60');
    useStudyStore.setState({
      voiceStatus: 'listening',
      voiceWakeStage: 'standby',
      lastVoiceTranscript: null,
      lastVoiceAction: null,
    });

    // Random lecture speech in standby does NOT pollute UI or awake state
    await useStudyStore
      .getState()
      .processVoiceTranscript('now notice the interrupt timer');
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    expect(useStudyStore.getState().lastVoiceTranscript).toBeNull();

    // Wake word enters Awake mode
    await useStudyStore.getState().processVoiceTranscript('Timer');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');
    expect(useStudyStore.getState().lastVoiceAction).toBe(
      'Listening for command…',
    );

    // Multiple bare commands while Awake run seamlessly AND keep voiceWakeStage === 'awake' (rolling timeout)
    await useStudyStore.getState().processVoiceTranscript('start 7b');
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lec 7B');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    await useStudyStore.getState().processVoiceTranscript('pause');
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    await useStudyStore.getState().processVoiceTranscript('resume');
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    // "sleep" / "standby" returns immediately to Standby while keeping mic active
    await useStudyStore.getState().processVoiceTranscript('sleep');
    expect(useStudyStore.getState().voiceStatus).toBe('listening');
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');

    // Wake again, then bare "mic off" stops listening WITHOUT corrupting voice_auto_listen
    await useStudyStore.getState().processVoiceTranscript('hey timer');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');
    await useStudyStore.getState().processVoiceTranscript('mic off');
    expect(useStudyStore.getState().voiceStatus).toBe('off');
    expect(useStudyStore.getState().voiceWakeStage).toBe('off');
    expect(useStudyStore.getState().settings.voice_auto_listen).toBe('true');

    // Test rolling timer resets cleanly across sequential commands
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const scheduledCallbacks: Array<{ cb: () => void; ms: number; cleared: boolean }> = [];
    (globalThis as any).setTimeout = (cb: () => void, ms: number) => {
      const entry = { cb, ms, cleared: false };
      scheduledCallbacks.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    };
    (globalThis as any).clearTimeout = (handle: unknown) => {
      if (handle && typeof handle === 'object' && 'cleared' in handle) {
        (handle as { cleared: boolean }).cleared = true;
      }
    };

    try {
      await useStudyStore.getState().setSetting('voice_awake_seconds', '30');
      useStudyStore.setState({
        voiceStatus: 'listening',
        voiceWakeStage: 'standby',
      });
      await useStudyStore.getState().processVoiceTranscript('Timer');
      expect(scheduledCallbacks.length).toBeGreaterThanOrEqual(1);
      const firstHandle = scheduledCallbacks[scheduledCallbacks.length - 1];
      expect(firstHandle.ms).toBe(30_000);
      expect(firstHandle.cleared).toBe(false);

      await useStudyStore.getState().processVoiceTranscript('pause');
      expect(firstHandle.cleared).toBe(true);
      const resetHandle = scheduledCallbacks[scheduledCallbacks.length - 1];
      expect(resetHandle).not.toBe(firstHandle);
      expect(resetHandle.ms).toBe(30_000);
      expect(resetHandle.cleared).toBe(false);
      expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

      await useStudyStore.getState().processVoiceTranscript('standby');
      expect(resetHandle.cleared).toBe(true);
      expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    } finally {
      globalThis.setTimeout = prevSetTimeout;
      globalThis.clearTimeout = prevClearTimeout;
    }
  });

  test('11. Parses rename, discard, and undo commands with strict wake-word gating', () => {
    expect(parseVoiceTranscript('Timer rename OS Lec 5')).toEqual({
      type: 'rename',
      lectureName: 'Lec 5',
      subject: 'OS',
    });

    expect(parseVoiceTranscript('Timer rename to Deep Work')).toEqual({
      type: 'rename',
      lectureName: 'Deep Work',
      subject: 'Work',
    });

    expect(parseVoiceTranscript('Timer change title to Graph Theory')).toEqual({
      type: 'rename',
      lectureName: 'Graph theory',
    });

    expect(parseVoiceTranscript('Timer discard')).toEqual({
      type: 'discard',
    });

    expect(parseVoiceTranscript('Timer discard session')).toEqual({
      type: 'discard',
    });

    expect(parseVoiceTranscript('Timer undo')).toEqual({
      type: 'undo_discard',
    });

    expect(parseVoiceTranscript('Timer restore session')).toEqual({
      type: 'undo_discard',
    });

    // Strict wake gate protects against background lectures mentioning discard/rename
    expect(parseVoiceTranscript('please discard this formula')).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'please discard this formula',
    });
  });
});
