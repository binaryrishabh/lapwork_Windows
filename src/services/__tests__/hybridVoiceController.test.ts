import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  addGeminiApiKeyToPool,
  clearGeminiKey,
  DEFAULT_GEMINI_MODEL,
  GEMINI_ENDPOINT_MODE_SETTING,
  GEMINI_KEY_SETTING,
  GEMINI_MODEL_SETTING,
  getGeminiApiKeyPool,
  getGeminiConfigStatus,
  interpretAudioWithGemini,
  normalizeGeminiModelId,
  parseGeminiRetryDelayMs,
  removeGeminiApiKeyFromPool,
  resetGeminiKeyCooldowns,
  setGeminiConfig,
  testGeminiKey,
  validateGeminiApiKey,
  type GeminiBridgeDbHooks,
  type GeminiFetchLike,
} from '../../../electron/geminiVoiceBridge';
import { setPlatformAdapter } from '../../platform';
import {
  resetWebFallbackStorage,
  webFallbackAdapter,
} from '../../platform/webFallbackAdapter';
import {
  parseGeminiVoiceActions,
  parseGeminiVoiceResponse,
  sanitizeVoiceTitle,
} from '../geminiVoiceClient';
import {
  DEFAULT_RECOVERY_PROBE_MS,
  DEFAULT_STABILITY_COOLDOWN_MS,
  ElectronHybridVoiceController,
  getHybridVoiceController,
  HybridVoiceStateMachine,
  isGenuineConnectivityError,
} from '../hybridVoiceController';
import {
  buildOfflineCommandGrammar,
  buildStandbyWakeGrammar,
  classifyStandbyWakeUtterance,
  getStandbyWakeRecognizerDebugInfo,
  isWakeGateCircuitTripped,
  preparePcm16kForVosk,
  releaseCachedVoskModel,
  releaseOfflineCommandRecognizer,
  releaseStandbyWakeRecognizer,
  resetWakeGateCircuitBreaker,
  resolveStandbyWakeMinSpeechRmsDb,
  setStandbyWakeModelLoaderForTest,
  STANDBY_WAKE_DISTRACTOR_TOKENS,
  STANDBY_WAKE_GATE_TIMEOUT_MS,
  STANDBY_WAKE_MIN_WORD_CONF,
  transcribePcm16kWithVosk,
  transcribeStandbyWakeGateWithVosk,
} from '../voskVoiceEngine';
import {
  beginPlaybackMute,
  isSpeaking,
  registerPlaybackMuteHandler,
  resetTtsSuppression,
  suppressVoiceForMs,
} from '../ttsService';
import {
  decideVoiceWakeWindowAction,
} from '../../../electron/voiceWakeActivation';
import {
  ensureAudioPipelineAlive,
  encodePcm16Wav,
  getSileroSensitivityGain,
  getSileroSensitivityProfile,
  normalizeSpeechClip,
  rmsToMeterPercent,
  shouldDiscardSpeechSegment,
  shouldDiscardStandbySpeech,
  SileroVadEngine,
} from '../sileroVadEngine';
import {
  filterCommandsForStandbyWake,
  parseVoiceCommands,
  parseVoiceTranscript,
} from '../voiceCommandParser';
import { executeVoiceCommand } from '../voiceService';
import {
  clearSheetsSyncDebounce,
  computeNetElapsedMs,
  createIdleTimerState,
  UNDO_WINDOW_MS,
  useStudyStore,
} from '../../store/useStudyStore';

function resetIsolatedTestStoreState(): void {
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
    lastSheetsSyncAt: null,
    lastSheetsSyncError: null,
    lastDiscardUndo: null,
    undoVault: [],
    autoPausedNotice: null,
    zenMode: false,
    voiceStatus: 'off',
    voiceWakeStage: 'off',
  });
}

beforeEach(() => {
  resetIsolatedTestStoreState();
});

afterEach(() => {
  resetIsolatedTestStoreState();
});
import { ALL_BUILTIN_TAGS } from '../../utils/subjects';

describe('HybridVoiceStateMachine (online priority, zero offline RAM, 60s stability)', () => {
  test('uses online-gemini with 0 MB offline RAM when online + key configured in auto mode', () => {
    let unloadCalls = 0;
    const sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: 50,
      initialMode: 'auto',
      initialIsOnline: true,
      onUnloadOffline: () => {
        unloadCalls += 1;
      },
    });

    sm.updateConfig({
      geminiConfigured: true,
      sileroReady: true,
      whisperReady: true,
      voskReady: true,
    });

    const st = sm.getStatus();
    expect(st.activeBackend).toBe('online-gemini');
    expect(st.offlineRamState).toBe('unloaded');
    expect(st.inFailover).toBe(false);
    expect(sm.shouldUseGemini()).toBe(true);
    expect(unloadCalls).toBe(0);
    sm.dispose();
  });

  test('fails over immediately to Whisper (or Vosk) on error, cancels cooldown on drop, and unloads after uninterrupted recovery', async () => {
    let unloadCalls = 0;
    const sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: 60,
      initialMode: 'auto',
      initialIsOnline: true,
      onUnloadOffline: () => {
        unloadCalls += 1;
      },
    });

    sm.updateConfig({
      geminiConfigured: true,
      sileroReady: true,
      whisperReady: true,
      voskReady: false,
    });

    // 1 transient failure stays online-gemini; 2 consecutive failures within 30s fail over to offline-whisper
    const firstFail = sm.onGeminiFailure('NETWORK', 'Connection reset');
    expect(firstFail.switchedToOffline).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    const fail = sm.onGeminiFailure('NETWORK', 'Connection reset');
    expect(fail.switchedToOffline).toBe(true);
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    expect(sm.getStatus().inFailover).toBe(true);
    sm.setOfflineRamState('loaded');

    // Recover connectivity -> enters 60ms stability window; should NOT unload immediately
    sm.onConnectionRecovered();
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    expect(unloadCalls).toBe(0);

    // Flaky drop mid-window must cancel cooldown and keep offline engine active
    await new Promise((r) => setTimeout(r, 25));
    sm.onNetworkDrop('Flaky wifi');
    await new Promise((r) => setTimeout(r, 60));
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    expect(sm.getStatus().offlineRamState).toBe('loaded');
    expect(unloadCalls).toBe(0);

    // Full uninterrupted stability cooldown -> returns to online-gemini and unloads offline RAM
    sm.onConnectionRecovered();
    await new Promise((r) => setTimeout(r, 90));
    const recovered = sm.getStatus();
    expect(recovered.inFailover).toBe(false);
    expect(recovered.activeBackend).toBe('online-gemini');
    expect(recovered.offlineRamState).toBe('unloaded');
    expect(unloadCalls).toBe(1);
    sm.dispose();
  });

  test('falls back to vosk when whisper is missing, and respects offline-only / online-only modes', () => {
    const sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: 30,
      initialMode: 'auto',
      initialIsOnline: true,
    });

    sm.updateConfig({
      geminiConfigured: true,
      whisperReady: false,
      voskReady: true,
    });

    expect(sm.onGeminiFailure('TIMEOUT', 'Timed out 1').switchedToOffline).toBe(false);
    expect(sm.onGeminiFailure('TIMEOUT', 'Timed out 2').switchedToOffline).toBe(true);
    expect(sm.getStatus().activeBackend).toBe('offline-vosk');

    sm.updateConfig({ mode: 'offline' });
    expect(sm.getStatus().activeBackend).toBe('offline-vosk');
    expect(sm.shouldUseGemini()).toBe(false);

    sm.updateConfig({ mode: 'online', isOnline: true });
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    const onlineFail = sm.onGeminiFailure('QUOTA', '429');
    expect(onlineFail.switchedToOffline).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    sm.dispose();
  });
});

describe('Audio Normalizer & WAV Encoder', () => {
  test('normalizeSpeechClip removes DC offset, boosts quiet clips at most 4x, and leaves AGC-clear clips untouched', () => {
    expect(normalizeSpeechClip(new Float32Array(0)).length).toBe(0);

    // Quiet signal (+0.02 DC offset, +/-0.05 amplitude) -> boosted 4x max -> ~0.20 peak
    const quiet = new Float32Array([0.07, -0.03, 0.07, -0.03]);
    const normalized = normalizeSpeechClip(quiet);
    let maxAbs = 0;
    let sum = 0;
    for (let i = 0; i < normalized.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(normalized[i]));
      sum += normalized[i];
    }
    expect(Math.abs(sum)).toBeLessThan(1e-5);
    expect(Math.abs(maxAbs - 0.2)).toBeLessThan(0.01);
    expect(maxAbs <= 1).toBe(true);

    // Already clear WebRTC-AGC clip (peak 0.6 >= 0.45) -> NOT re-amplified
    const agcClear = new Float32Array([0.6, -0.6, 0.4, -0.4]);
    const clearOut = normalizeSpeechClip(agcClear);
    let clearMax = 0;
    for (let i = 0; i < clearOut.length; i++) {
      clearMax = Math.max(clearMax, Math.abs(clearOut[i]));
    }
    expect(Math.abs(clearMax - 0.6)).toBeLessThan(0.01);
  });

  test('encodePcm16Wav emits valid 44-byte RIFF PCM16 WAV header and payload', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1]);
    const wav = encodePcm16Wav(samples, 16000);
    expect(wav.byteLength).toBe(44 + samples.length * 2);
    const ascii = String.fromCharCode(...wav.slice(0, 4));
    const waveTag = String.fromCharCode(...wav.slice(8, 12));
    expect(ascii).toBe('RIFF');
    expect(waveTag).toBe('WAVE');

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000); // sampleRate
    expect(view.getUint16(34, true)).toBe(16); // bitsPerSample
    expect(view.getUint32(40, true)).toBe(8); // data chunk bytes
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(16384);
  });
});

describe('Gemini Voice Response Parser', () => {
  test('parses fenced JSON, Hinglish rename, discard, undo, and tag resolution', () => {
    const fenced = [
      '```json',
      '{"intent":"rename","transcript":"timer rename OS lec 5","lectureName":"Lec 5","subject":"operating systems","minutes":0,"reason":""}',
      '```',
    ].join('\n');

    expect(parseGeminiVoiceResponse(fenced, ALL_BUILTIN_TAGS)).toEqual({
      type: 'rename',
      lectureName: 'Lec 5',
      subject: 'OS',
      transcript: 'timer rename OS lec 5',
    });

    expect(
      parseGeminiVoiceResponse(
        '{"intent":"discard","transcript":"timer session hatao"}',
        ALL_BUILTIN_TAGS,
      ),
    ).toEqual({
      type: 'discard',
      transcript: 'timer session hatao',
    });

    expect(
      parseGeminiVoiceResponse(
        '{"intent":"undo_discard","transcript":"wapas lao"}',
        ALL_BUILTIN_TAGS,
      ),
    ).toEqual({
      type: 'undo_discard',
      transcript: 'wapas lao',
    });

    expect(
      parseGeminiVoiceResponse(
        '{"intent":"add","transcript":"timer 15 minute add karo","minutes":15}',
        ALL_BUILTIN_TAGS,
      ),
    ).toEqual({
      type: 'add',
      minutes: 15,
      transcript: 'timer 15 minute add karo',
    });

    // Rejects out-of-range minutes and malformed strings safely
    expect(
      parseGeminiVoiceResponse('{"intent":"subtract","minutes":9999}', []).type,
    ).toBe('ignored');
    expect(parseGeminiVoiceResponse('not valid json', [])).toEqual({
      type: 'ignored',
      reason: 'unrecognized',
      raw: 'not valid json',
    });
  });
});

describe('Store Voice Rename & Undoable Discard', () => {
  test('renameActiveSession preserves running elapsed time and updates metadata', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();

    const t0 = 1_760_000_000_000;
    await useStudyStore.getState().start('Initial Topic', 'General', t0);
    await useStudyStore.getState().renameActiveSession('Lec 5', 'OS', t0 + 10_000);

    const active = useStudyStore.getState().activeTimer;
    expect(active.status).toBe('running');
    expect(active.startedAtEpochMs).toBe(t0);
    expect(active.lectureName).toBe('Lec 5');
    expect(active.subject).toBe('OS');
  });

  test('discardWithUndo and undoLastDiscard restore running timer state inside 15s window and expire after', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();

    const t0 = 1_760_000_000_000;
    await useStudyStore.getState().start('Deep Work', 'Work', t0);

    const res = await executeVoiceCommand(
      { type: 'discard' },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 + 45_000 },
    );
    expect(res.executed).toBe(true);
    expect(res.hasUndoAction).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('idle');

    // Undo after 3 seconds -> restores running session cleanly with ~45s accumulated
    const undoRes = await executeVoiceCommand(
      { type: 'undo_discard' },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 + 48_000 },
    );
    expect(undoRes.executed).toBe(true);
    const restored = useStudyStore.getState().activeTimer;
    expect(restored.status).toBe('running');
    expect(restored.lectureName).toBe('Deep Work');
    expect(restored.subject).toBe('Work');
    expect(restored.accumulatedMs).toBe(45_000);

    // Undo still succeeds at +10s inside the 15s window, and expires after > 15s
    await useStudyStore.getState().discardWithUndo(t0 + 60_000);
    const stillValidUndo = await useStudyStore
      .getState()
      .undoLastDiscard(t0 + 70_000);
    expect(stillValidUndo).toBe(true);
    await useStudyStore.getState().discardWithUndo(t0 + 72_000);
    const expiredUndo = await useStudyStore
      .getState()
      .undoLastDiscard(t0 + 88_000);
    expect(expiredUndo).toBe(false);
    expect(useStudyStore.getState().activeTimer.status).toBe('idle');
  });
});

function createMemoryGeminiHooks(): GeminiBridgeDbHooks & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    safeStorage: null,
    getSetting: (k) => store.get(k) ?? null,
    setSetting: (k, v) => {
      store.set(k, v);
    },
    deleteSetting: (k) => {
      store.delete(k);
    },
  };
}

describe('Gemini Bridge Key Validation & Auto Endpoint Routing (AQ. + AIza)', () => {
  test('accepts both AIza... and AQ.... keys and sends x-goog-api-key header without ?key= query param', async () => {
    expect(validateGeminiApiKey('  ')).toBeNull();
    expect(validateGeminiApiKey('  AIzaSyDemoKey1234  ')).toBe('AIzaSyDemoKey1234');
    expect(validateGeminiApiKey('  AQ.Ab8RN6DemoKey99  ')).toBe('AQ.Ab8RN6DemoKey99');

    const hooks = createMemoryGeminiHooks();
    const aizaCfg = setGeminiConfig(hooks, { apiKey: 'AIzaSyDemoKey1234' });
    expect(aizaCfg.configured).toBe(true);
    expect(aizaCfg.maskedKey).toBe('AIza...1234');

    const seenCalls: Array<{ url: string; apiKeyHeader: string | null }> = [];
    const devFetch: GeminiFetchLike = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenCalls.push({
        url: String(input),
        apiKeyHeader: headers.get('x-goog-api-key'),
      });
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as GeminiFetchLike;

    const testRes = await testGeminiKey(hooks, { fetchImpl: devFetch });
    expect(testRes.ok).toBe(true);
    expect(testRes.endpointMode).toBe('developer');
    expect(hooks.store.get(GEMINI_ENDPOINT_MODE_SETTING)).toBe('developer');
    expect(seenCalls.length).toBe(1);
    expect(seenCalls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(seenCalls[0].url.includes('?key=')).toBe(false);
    expect(seenCalls[0].apiKeyHeader).toBe('AIzaSyDemoKey1234');
  });

  test('AQ. key automatically retries Vertex AI Express on HTTP 400/401/403 and caches vertex_express endpoint', async () => {
    for (const devStatus of [400, 401, 403] as const) {
      const hooks = createMemoryGeminiHooks();
      const aqCfg = setGeminiConfig(hooks, { apiKey: 'AQ.Ab8RN6VertexKey42' });
      expect(aqCfg.configured).toBe(true);
      expect(aqCfg.maskedKey).toBe('AQ.A...ey42');

      const seenCalls: Array<{ url: string; apiKeyHeader: string | null }> = [];
      const fallbackFetch: GeminiFetchLike = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        seenCalls.push({ url, apiKeyHeader: headers.get('x-goog-api-key') });

        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return new Response(
            JSON.stringify({ error: { message: 'API key not valid.' } }),
            { status: devStatus },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"intent":"pause","transcript":"timer pause"}' }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }) as GeminiFetchLike;

      const testRes = await testGeminiKey(hooks, { fetchImpl: fallbackFetch });
      expect(testRes.ok).toBe(true);
      expect(testRes.endpointMode).toBe('vertex_express');
      expect(hooks.store.get(GEMINI_ENDPOINT_MODE_SETTING)).toBe('vertex_express');
      expect(seenCalls.map((c) => c.url)).toEqual([
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
        'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent',
      ]);
      expect(seenCalls.every((c) => c.apiKeyHeader === 'AQ.Ab8RN6VertexKey42')).toBe(
        true,
      );

      // Subsequent voice:gemini-interpret must hit Vertex Express directly (single request, zero probe)
      seenCalls.length = 0;
      const interpretRes = await interpretAudioWithGemini(
        hooks,
        {
          wavBase64: 'UklGRg==',
          wakeWord: 'timer',
          wakeStage: 'standby',
          activeTimer: {
            status: 'running',
            lectureName: 'Deep Work',
            subject: 'Work',
            netMinutes: 10,
          },
          tags: [{ code: 'Work', label: 'Deep Work' }],
        },
        { fetchImpl: fallbackFetch },
      );
      expect(interpretRes.ok).toBe(true);
      expect(interpretRes.endpointMode).toBe('vertex_express');
      expect(seenCalls.length).toBe(1);
      expect(seenCalls[0].url).toBe(
        'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent',
      );
      expect(seenCalls[0].apiKeyHeader).toBe('AQ.Ab8RN6VertexKey42');

      clearGeminiKey(hooks);
      expect(hooks.store.has(GEMINI_ENDPOINT_MODE_SETTING)).toBe(false);
    }
  });

  test('v3.4.4 fixes: dB mic meter scaling, genuine-only failover, and zero tag hallucination on "Lecture 5E"', () => {
    // 1. Perceptual dBFS meter curve (-42 dB -> 0%, -6 dB -> 100%)
    expect(rmsToMeterPercent(0.005)).toBe(0);
    expect(rmsToMeterPercent(0)).toBe(0);
    expect(rmsToMeterPercent(0.025)).toBeGreaterThan(20);
    expect(rmsToMeterPercent(0.025)).toBeLessThan(40);
    expect(rmsToMeterPercent(0.15)).toBeGreaterThanOrEqual(70);
    expect(rmsToMeterPercent(0.8)).toBe(100);
    expect(rmsToMeterPercent(1.5)).toBe(100);
    expect(getSileroSensitivityGain()).toBe(1.0);
    expect(getSileroSensitivityGain('normal')).toBe(1.0);
    expect(getSileroSensitivityGain('high')).toBe(1.6);
    expect(getSileroSensitivityGain('max')).toBe(2.4);

    // 2. Auto mode does NOT fail over on ignored / malformed JSON / API_ERROR / AUTH
    const sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: 50,
      initialMode: 'auto',
      initialIsOnline: true,
    });
    sm.updateConfig({
      geminiConfigured: true,
      sileroReady: true,
      whisperReady: true,
      voskReady: true,
    });
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    expect(sm.getStatus().lastFailoverDetail).toBeNull();

    for (const nonFailoverCode of ['API_ERROR', 'AUTH', 'IGNORED', 'NO_KEY']) {
      expect(isGenuineConnectivityError(nonFailoverCode)).toBe(false);
      const res = sm.onGeminiFailure(nonFailoverCode, 'Transient parse glitch');
      expect(res.switchedToOffline).toBe(false);
      expect(sm.getStatus().activeBackend).toBe('online-gemini');
      expect(sm.getStatus().inFailover).toBe(false);
      expect(sm.getStatus().lastFailoverDetail).toBeNull();
    }

    // Genuine connectivity / quota / 5xx errors DO trigger failover and record reason
    for (const realCode of ['NETWORK', 'TIMEOUT', 'QUOTA', 'SERVER']) {
      expect(isGenuineConnectivityError(realCode)).toBe(true);
    }
    expect(sm.onGeminiFailure('TIMEOUT', 'Transient timeout 1').switchedToOffline).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    const timeoutRes = sm.onGeminiFailure('TIMEOUT', 'Timed out after 10000ms');
    expect(timeoutRes.switchedToOffline).toBe(true);
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    expect(sm.getStatus().inFailover).toBe(true);
    expect(sm.getStatus().lastFailoverDetail?.reason).toBe(
      'Timed out after 10000ms',
    );
    sm.dispose();

    // 3. Zero subject/tag hallucination when user speaks "Lecture 5E" with tag: null
    const parsedStart = parseGeminiVoiceResponse(
      '{"intent":"start","transcript":"timer start lecture 5E","title":"Lecture 5E","tag":null,"minutes":0,"reason":""}',
      ALL_BUILTIN_TAGS,
    );
    expect(parsedStart).toEqual({
      type: 'start',
      lectureName: 'Lecture 5E',
      transcript: 'timer start lecture 5E',
    });
    expect('subject' in parsedStart).toBe(false);
  });

  test('v3.4.5 fixes: parses and executes multi-step Hindi commands and increments version on rename', async () => {
    const multiRaw = JSON.stringify({
      transcript: 'iska naam lecture 7E kar do aur 5 minute jod do',
      actions: [
        { intent: 'rename', title: 'Lecture 7E', tag: null },
        { intent: 'add', minutes: 5 },
      ],
    });
    const parsedMulti = parseGeminiVoiceActions(multiRaw, ALL_BUILTIN_TAGS);
    expect(parsedMulti.transcript).toBe(
      'iska naam lecture 7E kar do aur 5 minute jod do',
    );
    expect(parsedMulti.actions).toEqual([
      {
        type: 'rename',
        lectureName: 'Lecture 7E',
        transcript: 'iska naam lecture 7E kar do aur 5 minute jod do',
      },
      {
        type: 'add',
        minutes: 5,
        transcript: 'iska naam lecture 7E kar do aur 5 minute jod do',
      },
    ]);

    // Store executes sequential actions cleanly while keeping existing subject & updating title/version
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    const t0 = 1_760_000_000_000;
    await useStudyStore.getState().start('Lecture 5E', 'General', t0);
    const prevVersion = useStudyStore.getState().activeTimer.version;

    const chainRes = await useStudyStore
      .getState()
      .processParsedVoiceCommands(parsedMulti.actions, parsedMulti.transcript, {
        ignoreEchoSuppression: true,
        nowMs: t0,
      });

    expect(chainRes.result.executed).toBe(true);
    expect(chainRes.result.toastMessage).toBe(
      'Renamed to "Lecture 7E" · Added +5m · Total 5m',
    );
    const updatedTimer = useStudyStore.getState().activeTimer;
    expect(updatedTimer.lectureName).toBe('Lecture 7E');
    expect(updatedTimer.subject).toBe('General');
    expect(computeNetElapsedMs(updatedTimer, t0)).toBe(5 * 60_000);
    expect(updatedTimer.version).toBe(prevVersion + 2);
    expect(useStudyStore.getState().lastVoiceTranscript).toBe(
      'iska naam lecture 7E kar do aur 5 minute jod do',
    );
  });

  test('defaults to gemini-3.5-flash-lite, strips models/ prefix, and auto-migrates deprecated presets', async () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(normalizeGeminiModelId('  models/gemini-3.5-flash-lite  ')).toBe(
      'gemini-3.5-flash-lite',
    );
    expect(normalizeGeminiModelId('models/gemini-3.8-flash')).toBe(
      'gemini-3.8-flash',
    );
    expect(normalizeGeminiModelId('   ')).toBe('gemini-3.5-flash-lite');

    // Strip leading models/ prefix when saving custom model ID
    const hooks = createMemoryGeminiHooks();
    const customSaved = setGeminiConfig(hooks, {
      apiKey: 'AIzaSyCustomTestKey',
      model: '  models/gemini-3.8-flash  ',
    });
    expect(customSaved.model).toBe('gemini-3.8-flash');
    expect(hooks.store.get(GEMINI_MODEL_SETTING)).toBe('gemini-3.8-flash');

    // Auto-migrate legacy deprecated preset on getGeminiConfigStatus & interpretAudioWithGemini
    for (const deprecated of [
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
    ]) {
      hooks.store.set(GEMINI_MODEL_SETTING, deprecated);
      const status = getGeminiConfigStatus(hooks);
      expect(status.model).toBe('gemini-3.5-flash-lite');
      expect(hooks.store.get(GEMINI_MODEL_SETTING)).toBe(
        'gemini-3.5-flash-lite',
      );

      hooks.store.set(GEMINI_MODEL_SETTING, deprecated);
      let requestedUrl = '';
      const mockFetch: GeminiFetchLike = (async (input: RequestInfo | URL) => {
        requestedUrl = String(input);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"intent":"pause","transcript":"timer pause"}' }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }) as GeminiFetchLike;

      const interpretRes = await interpretAudioWithGemini(
        hooks,
        {
          wavBase64: 'UklGRg==',
          wakeWord: 'timer',
          wakeStage: 'standby',
          activeTimer: {
            status: 'idle',
            lectureName: '',
            subject: 'General',
            netMinutes: 0,
          },
          tags: [],
        },
        { fetchImpl: mockFetch },
      );
      expect(interpretRes.ok).toBe(true);
      expect(requestedUrl).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      );
      expect(hooks.store.get(GEMINI_MODEL_SETTING)).toBe(
        'gemini-3.5-flash-lite',
      );
    }
  });

  test('v3.4.6 fixes: 2-strike Auto failover, 15s probe / 60s unload cooldown, transient retry, standby gate, and persistent Settings tab', async () => {
    expect(DEFAULT_RECOVERY_PROBE_MS).toBe(15_000);
    expect(DEFAULT_STABILITY_COOLDOWN_MS).toBe(60_000);

    // 1. Two-strike rule with synthetic clock, quota cooldown, success reset, and offline immediate switch
    let clockMs = 1_000_000;
    let unloadCount = 0;
    const sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: 40,
      initialMode: 'auto',
      initialIsOnline: true,
      nowFn: () => clockMs,
      onUnloadOffline: () => {
        unloadCount += 1;
      },
    });
    sm.updateConfig({
      geminiConfigured: true,
      sileroReady: true,
      whisperReady: true,
      voskReady: true,
    });

    // Single QUOTA stays on online-gemini and sets 4s cooldown
    expect(sm.onGeminiFailure('QUOTA', '429 RPM').switchedToOffline).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    expect(sm.getStatus().inFailover).toBe(false);
    expect(sm.getQuotaCooldownRemainingMs()).toBe(4_000);

    // Success resets strike counter immediately
    sm.onGeminiSuccess();
    expect(sm.getQuotaCooldownRemainingMs()).toBe(0);

    // Single TIMEOUT stays online-gemini; another TIMEOUT 35s later resets the 30s window so still online-gemini
    expect(sm.onGeminiFailure('TIMEOUT', 'Blip 1').switchedToOffline).toBe(false);
    clockMs += 35_000;
    expect(sm.onGeminiFailure('TIMEOUT', 'Blip 2 outside window').switchedToOffline).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');

    // Second failure within 30s flips Auto cleanly into offline failover
    clockMs += 5_000;
    expect(sm.onGeminiFailure('SERVER', '503 Bad Gateway').switchedToOffline).toBe(true);
    expect(sm.getStatus().inFailover).toBe(true);
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    sm.setOfflineRamState('loaded');

    // Repeated recovery pings do NOT restart/delay the stability countdown; offline RAM unloads once cooldown completes
    sm.onConnectionRecovered();
    expect(sm.isStabilityTimerRunning()).toBe(true);
    sm.onConnectionRecovered();
    expect(unloadCount).toBe(0);
    await new Promise((r) => setTimeout(r, 65));
    expect(sm.getStatus().inFailover).toBe(false);
    expect(sm.getStatus().activeBackend).toBe('online-gemini');
    expect(unloadCount).toBe(1);

    // Offline state switches immediately even on 1 failure
    sm.updateConfig({ isOnline: false });
    expect(sm.onGeminiFailure('TIMEOUT', 'Offline').switchedToOffline).toBe(true);
    expect(sm.getStatus().inFailover).toBe(true);
    expect(sm.getStatus().activeBackend).toBe('offline-whisper');
    sm.dispose();

    // 2. Transient 5xx single retry in interpretAudioWithGemini
    const hooks = createMemoryGeminiHooks();
    setGeminiConfig(hooks, { apiKey: 'AIzaRetryTestKey' });
    let attemptCount = 0;
    const flakyFetch: GeminiFetchLike = (async () => {
      attemptCount += 1;
      if (attemptCount === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Temporary 503' } }),
          { status: 503 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '{"intent":"wake","transcript":"timer"}' }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as GeminiFetchLike;

    const retryRes = await interpretAudioWithGemini(
      hooks,
      {
        wavBase64: 'UklGRg==',
        wakeWord: 'timer',
        wakeStage: 'standby',
        activeTimer: {
          status: 'idle',
          lectureName: '',
          subject: 'General',
          netMinutes: 0,
        },
        tags: [],
      },
      { fetchImpl: flakyFetch, retryDelayMs: 0 },
    );
    expect(retryRes.ok).toBe(true);
    expect(attemptCount).toBe(2);

    // 3. Dead-silence-only speech gate (never drops brisk 160ms+ wake words or soft speech)
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 140, speechRmsDb: -20 }),
    ).toBe(true);
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 180, speechRmsDb: -20 }),
    ).toBe(false);
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 450, speechRmsDb: -56 }),
    ).toBe(true);
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 260, speechRmsDb: -44 }),
    ).toBe(false);
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 420, speechRmsDb: -24 }),
    ).toBe(false);

    // 4. Persistent Settings tab in store
    expect(useStudyStore.getState().activeSettingsTab).toBe('general');
    useStudyStore.getState().setActiveSettingsTab('voice');
    expect(useStudyStore.getState().activeSettingsTab).toBe('voice');
    useStudyStore.getState().setActiveSettingsTab('focus-guard');
    expect(useStudyStore.getState().activeSettingsTab).toBe('guard');
    useStudyStore.getState().setActiveSettingsTab('general');
  });

  test('v3.4.7 fixes: Standby->Awake transition on direct commands & pill toggle, soft speech capture, Delete/Pause/101E parsing, and tag preservation', async () => {
    // 1. State machine & SileroVadEngine stage synchronization
    const sm = new HybridVoiceStateMachine({
      initialMode: 'auto',
      initialIsOnline: true,
    });
    sm.setWakeStage('standby');
    expect(sm.getWakeStage()).toBe('standby');
    expect(
      sm.applyRecognizedCommandStage([{ type: 'start', lectureName: '' }]),
    ).toBe('awake');
    expect(sm.getWakeStage()).toBe('awake');
    expect(sm.applyRecognizedCommandStage([{ type: 'sleep_voice' }])).toBe(
      'standby',
    );
    expect(sm.applyRecognizedCommandStage([{ type: 'pause' }])).toBe('awake');
    expect(sm.applyRecognizedCommandStage([{ type: 'mic_off' }])).toBe('off');
    sm.dispose();

    const vad = new SileroVadEngine();
    expect(vad.getStage()).toBe('standby');
    vad.setStage('awake');
    expect(vad.getStage()).toBe('awake');

    const controller = getHybridVoiceController();
    controller.setStage('awake');
    expect(controller.getStage()).toBe('awake');
    controller.setStage('standby');
    expect(controller.getStage()).toBe('standby');

    // 2. Soft & short speech allowed in both Standby (-50 dB / 200ms) and Awake (-52 dB / 160ms)
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 260, speechRmsDb: -44 }),
    ).toBe(false);
    expect(
      shouldDiscardStandbySpeech({ speechDurationMs: 260, speechRmsDb: -58 }),
    ).toBe(true);
    expect(
      shouldDiscardSpeechSegment('awake', {
        speechDurationMs: 170,
        speechRmsDb: -49,
      }),
    ).toBe(false);
    expect(
      shouldDiscardSpeechSegment('awake', {
        speechDurationMs: 120,
        speechRmsDb: -25,
      }),
    ).toBe(true);

    // 3. Gemini + local parser coverage for Delete the session, Pause, and 101E
    expect(
      parseGeminiVoiceActions(
        '{"intent":"discard","transcript":"delete the session"}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([{ type: 'discard', transcript: 'delete the session' }]);
    expect(
      parseGeminiVoiceActions(
        '{"intent":"delete","transcript":"delete"}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([{ type: 'discard', transcript: 'delete' }]);
    expect(
      parseGeminiVoiceActions(
        '{"intent":"pause","transcript":"pause"}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([{ type: 'pause', transcript: 'pause' }]);
    expect(
      parseGeminiVoiceActions(
        '{"intent":"rename","transcript":"rename the session to 101E","title":"101E","tag":null}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'rename',
        lectureName: '101E',
        transcript: 'rename the session to 101E',
      },
    ]);

    expect(parseVoiceTranscript('Timer delete the session')).toEqual({
      type: 'discard',
    });
    expect(parseVoiceTranscript('Timer pause the session')).toEqual({
      type: 'pause',
    });
    expect(parseVoiceTranscript('Timer rename the session to 101E')).toEqual({
      type: 'rename',
      lectureName: 'Lec 101E',
    });

    // 4. Store: direct Standby command transitions to Awake, preserves selected tag OS, toggles pill stage, and discards cleanly while paused
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');
    await useStudyStore.getState().setSetting('voice_awake_seconds', '60');
    await useStudyStore.getState().setSetting('last_subject', 'OS');

    useStudyStore.setState({
      voiceStatus: 'listening',
      voiceWakeStage: 'standby',
    });

    // One-shot "timer start the session" in Standby with last_subject = 'OS' -> MUST keep 'OS' AND transition to 'awake'!
    const t0 = 1_760_000_000_000;
    const startRes = await useStudyStore
      .getState()
      .processParsedVoiceCommands(
        [{ type: 'wake' }, { type: 'start', lectureName: '' }],
        'timer start the session',
        { ignoreEchoSuppression: true, nowMs: t0 },
      );
    expect(startRes.result.executed).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(useStudyStore.getState().activeTimer.subject).toBe('OS');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');
    expect(controller.getStage()).toBe('awake');

    // Rename without tag preserves OS and keeps Awake
    await useStudyStore
      .getState()
      .processParsedVoiceCommands(
        [{ type: 'rename', lectureName: '101E' }],
        'rename the session to 101E',
        { ignoreEchoSuppression: true, nowMs: t0 + 10_000 },
      );
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('101E');
    expect(useStudyStore.getState().activeTimer.subject).toBe('OS');

    // Pause while Awake
    await useStudyStore
      .getState()
      .processParsedVoiceCommands([{ type: 'pause' }], 'pause', {
        ignoreEchoSuppression: true,
        nowMs: t0 + 20_000,
      });
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    // Delete while paused -> discards with 6s undo and resets timer cleanly
    const discardRes = await useStudyStore
      .getState()
      .processParsedVoiceCommands([{ type: 'discard' }], 'delete the session', {
        ignoreEchoSuppression: true,
        nowMs: t0 + 25_000,
      });
    expect(discardRes.result.executed).toBe(true);
    expect(discardRes.result.hasUndoAction).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('idle');

    // 1-click pill toggle swaps Awake <-> Standby
    await useStudyStore.getState().toggleVoiceWakeStage();
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    expect(controller.getStage()).toBe('standby');
    await useStudyStore.getState().toggleVoiceWakeStage();
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');
    expect(controller.getStage()).toBe('awake');

    // Clean up shared test state and clear rolling timer handle
    await useStudyStore.getState().sleepVoiceToStandby();
    await useStudyStore.getState().setSetting('last_subject', 'General');
    useStudyStore.getState().clearDiscardUndo();
    useStudyStore.setState({ voiceStatus: 'off', voiceWakeStage: 'off' });
    controller.setStage('off');
  });

  test('v3.4.8 features: sanitizeVoiceTitle, set_tag vs rename separation, app-wide intents, 15s post-TTS save/discard undo, and resumeLastSession', async () => {
    // 1. Clean title sanitizer strips wrappers, collapses duplicate prefixes, and compacts alphanumeric codes
    expect(sanitizeVoiceTitle('लेक्चर का नाम लेक्चर 2013 ई रख दो')).toBe(
      'Lecture 2013E',
    );
    expect(sanitizeVoiceTitle('Lecture Lecture 2013 e')).toBe('Lecture 2013E');
    expect(sanitizeVoiceTitle('2013 f rakh do')).toBe('2013F');
    expect(sanitizeVoiceTitle('Chapter Chapter 4 kar do')).toBe('Chapter 4');
    expect(sanitizeVoiceTitle('the session to 101 e')).toBe('101E');

    // 2. Gemini parser: set_tag, navigate, set_theme, resume_last_session, app_action, query_stats, chained set_tag + rename, none
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"change topic to engineering mathematics","actions":[{"intent":"set_tag","tag":"EM"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_tag',
        subject: 'EM',
        transcript: 'change topic to engineering mathematics',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"topic OS kar do aur naam lecture 2013 E rakh do","actions":[{"intent":"set_tag","tag":"OS"},{"intent":"rename","title":"Lecture 2013 e","tag":null}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_tag',
        subject: 'OS',
        transcript: 'topic OS kar do aur naam lecture 2013 E rakh do',
      },
      {
        type: 'rename',
        lectureName: 'Lecture 2013E',
        transcript: 'topic OS kar do aur naam lecture 2013 E rakh do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"voice settings kholo aur light mode kar do","actions":[{"intent":"navigate","target":"settings","settingsTab":"voice"},{"intent":"set_theme","theme":"light"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'navigate',
        target: 'settings',
        settingsTab: 'voice',
        transcript: 'voice settings kholo aur light mode kar do',
      },
      {
        type: 'set_theme',
        theme: 'light',
        transcript: 'voice settings kholo aur light mode kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"starts open karo","actions":[{"intent":"navigate","target":"analytics"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'navigate',
        target: 'analytics',
        transcript: 'starts open karo',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"pichla session resume kar do","actions":[{"intent":"resume_last_session"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'resume_last_session',
        transcript: 'pichla session resume kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"camera guard on karo aur streak batao","actions":[{"intent":"app_action","action":"camera_guard_on"},{"intent":"query_stats","scope":"streak"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'app_action',
        action: 'camera_guard_on',
        transcript: 'camera guard on karo aur streak batao',
      },
      {
        type: 'query_stats',
        scope: 'streak',
        transcript: 'camera guard on karo aur streak batao',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"background noise","actions":[{"intent":"none"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'ignored',
        reason: 'unrecognized',
        raw: 'background noise',
        transcript: 'background noise',
      },
    ]);

    // 3. Store behavior: 15s UNDO_WINDOW_MS, setActiveTag does NOT overwrite title, save undo + resumeLastSession without double counting
    expect(UNDO_WINDOW_MS).toBe(15000);
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();

    const t0 = Date.now() - 1_000_000;
    await useStudyStore.getState().start('Lecture 11E', 'OS', t0);
    await useStudyStore.getState().setActiveTag('EM', t0 + 5_000);
    expect(useStudyStore.getState().activeTimer.subject).toBe('EM');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lecture 11E');

    // Navigate & stats & theme execution via voice service
    const navRes = await executeVoiceCommand(
      { type: 'navigate', target: 'settings', settingsTab: 'voice' },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 + 6_000 },
    );
    expect(navRes.executed).toBe(true);
    expect(useStudyStore.getState().activeNavTab).toBe('settings');
    expect(useStudyStore.getState().activeSettingsTab).toBe('voice');

    // Save session at +10m -> recorded with undo window, then test accidental save undo at +10s
    const tSave = t0 + 10 * 60_000;
    const saved = await useStudyStore.getState().saveAndReset(tSave);
    expect(saved).not.toBeNull();
    const savedId = saved!.id;
    expect(useStudyStore.getState().sessions.some((s) => s.id === savedId)).toBe(true);

    // Undo accidental save 10s later -> removes saved entry and restores running timer at 10m!
    const undoSaveOk = await useStudyStore.getState().undoLastDiscard(tSave + 10_000);
    expect(undoSaveOk).toBe(true);
    expect(useStudyStore.getState().sessions.some((s) => s.id === savedId)).toBe(false);
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(computeNetElapsedMs(useStudyStore.getState().activeTimer, tSave + 10_000)).toBe(
      10 * 60_000,
    );

    // Save again to test resumeLastSession AFTER 15s undo expires (zero duplicate entries)
    const saved2 = await useStudyStore.getState().saveAndReset(tSave + 70_000);
    expect(saved2).not.toBeNull();
    const sessionsBeforeResume = useStudyStore.getState().sessions.length;

    // Wait-guard check: if a new timer is already running, refuse cleanly without clobbering it
    await useStudyStore.getState().start('Current Topic', 'Work', tSave + 100_000);
    const blockedResume = await useStudyStore
      .getState()
      .resumeLastSession(tSave + 105_000);
    expect(blockedResume.ok).toBe(false);

    // Clear active timer cleanly, then resumeLastSession restores saved2 duration & removes saved2 from history
    await useStudyStore.getState().resetTimer(tSave + 106_000);
    const tResume = tSave + 120_000;
    const resumed = await useStudyStore.getState().resumeLastSession(tResume);
    expect(resumed.ok).toBe(true);
    expect(useStudyStore.getState().sessions.length).toBe(sessionsBeforeResume - 1);
    expect(useStudyStore.getState().sessions.some((s) => s.id === saved2!.id)).toBe(false);
    const resumedTimer = useStudyStore.getState().activeTimer;
    expect(resumedTimer.status).toBe('running');
    expect(resumedTimer.lectureName).toBe('Lecture 11E');
    expect(resumedTimer.subject).toBe('EM');
    expect(computeNetElapsedMs(resumedTimer, tResume)).toBe(saved2!.totalMs);

    // Final clean up
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('last_subject', 'General');
    useStudyStore.getState().setActiveSettingsTab('general');
    useStudyStore.getState().setActiveNavTab('focus');
    useStudyStore.getState().clearDiscardUndo();
  });

  test('v3.4.9 features: strict Standby Timer wake-word guard, open/close mini-window intents, set_video_length voice & store persistence', async () => {
    // 1. Strict Standby hard code guard (blocks non-wake background speech, allows Timer wake & one-shot Timer commands, allows Undo ONLY during 15s undo window)
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'pause' }],
        'pause',
        'timer',
        false,
      ).allowed,
    ).toBe(false);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'start', lectureName: '' }],
        'start the session',
        'timer',
        false,
      ).allowed,
    ).toBe(false);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'discard' }],
        'delete the session',
        'timer',
        false,
      ).allowed,
    ).toBe(false);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'wake' }],
        'timer',
        'timer',
        false,
      ).allowed,
    ).toBe(true);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'pause' }],
        'टाइमर रुक जाओ',
        'timer',
        false,
      ).allowed,
    ).toBe(true);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'undo_discard' }],
        'undo',
        'timer',
        true,
      ).allowed,
    ).toBe(true);
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'undo_discard' }],
        'undo',
        'timer',
        false,
      ).allowed,
    ).toBe(false);

    // Verify Store enforces strict Standby wake gate cleanly
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');
    await useStudyStore.getState().setSetting('voice_wake_word', 'timer');
    useStudyStore.getState().clearDiscardUndo();

    const t0 = Date.now() - 500_000;
    await useStudyStore.getState().start('Algorithms Lec 4', 'Algo', t0);
    useStudyStore.setState({
      voiceStatus: 'listening',
      voiceWakeStage: 'standby',
    });

    // Without "Timer" in Standby -> Pause / Start / Delete / Undo(expired) MUST be ignored & stage stays 'standby'
    const noWakePause = await useStudyStore
      .getState()
      .processParsedVoiceCommands([{ type: 'pause' }], 'pause', {
        ignoreEchoSuppression: true,
        nowMs: t0 + 10_000,
      });
    expect(noWakePause.command.type).toBe('ignored');
    expect(noWakePause.result.executed).toBe(false);
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    expect(useStudyStore.getState().activeTimer.status).toBe('running');

    const noWakeDelete = await useStudyStore
      .getState()
      .processParsedVoiceCommands(
        [{ type: 'discard' }],
        'delete the session',
        { ignoreEchoSuppression: true, nowMs: t0 + 12_000 },
      );
    expect(noWakeDelete.command.type).toBe('ignored');
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    expect(useStudyStore.getState().activeTimer.status).toBe('running');

    // One-shot "Timer pause" in Standby executes & transitions to 'awake'
    const oneShotPause = await useStudyStore
      .getState()
      .processParsedVoiceCommands(
        [{ type: 'pause' }],
        'timer pause',
        { ignoreEchoSuppression: true, nowMs: t0 + 20_000 },
      );
    expect(oneShotPause.result.executed).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    // Reset to Standby, test "Timer" wake alone -> moves to 'awake'
    await useStudyStore.getState().sleepVoiceToStandby();
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');
    await useStudyStore
      .getState()
      .processParsedVoiceCommands([{ type: 'wake' }], 'timer', {
        ignoreEchoSuppression: true,
        nowMs: t0 + 22_000,
      });
    expect(useStudyStore.getState().voiceWakeStage).toBe('awake');

    // Put back in Standby, test Discard -> Undo allowed in Standby inside 15s window
    await useStudyStore.getState().discardWithUndo(t0 + 25_000);
    await useStudyStore.getState().sleepVoiceToStandby();
    const standbyUndo = await useStudyStore
      .getState()
      .processParsedVoiceCommands([{ type: 'undo_discard' }], 'undo', {
        ignoreEchoSuppression: true,
        nowMs: t0 + 30_000,
      });
    expect(standbyUndo.result.executed).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');

    // Reset back to standby with no active undo & idle timer -> Start without Timer blocked
    await useStudyStore.getState().resetTimer(t0 + 31_000);
    useStudyStore.getState().clearDiscardUndo();
    await useStudyStore.getState().sleepVoiceToStandby();
    const noWakeStart = await useStudyStore
      .getState()
      .processParsedVoiceCommands(
        [{ type: 'start', lectureName: '' }],
        'start the session',
        { ignoreEchoSuppression: true, nowMs: t0 + 32_000 },
      );
    expect(noWakeStart.result.executed).toBe(false);
    expect(useStudyStore.getState().activeTimer.status).toBe('idle');
    expect(useStudyStore.getState().voiceWakeStage).toBe('standby');

    // 2. Gemini + offline parser coverage for set_video_length & mini window open/close
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"is lecture ki video length 1 ghanta 45 minute daal do","actions":[{"intent":"set_video_length","durationSeconds":6300,"target":"active"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_video_length',
        durationSeconds: 6300,
        target: 'active',
        transcript: 'is lecture ki video length 1 ghanta 45 minute daal do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"pichle lecture ki video length 1 ghanta 20 minute kar do","actions":[{"intent":"set_video_length","durationSeconds":4800,"target":"last_saved"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_video_length',
        durationSeconds: 4800,
        target: 'last_saved',
        transcript: 'pichle lecture ki video length 1 ghanta 20 minute kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"video length hata do","actions":[{"intent":"set_video_length","durationSeconds":null,"target":"active"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_video_length',
        durationSeconds: null,
        target: 'active',
        transcript: 'video length hata do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"start lecture 8A and video length 90 minutes","actions":[{"intent":"start","title":"Lecture 8A","tag":null},{"intent":"set_video_length","minutes":90,"target":"active"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'start',
        lectureName: 'Lecture 8A',
        transcript: 'start lecture 8A and video length 90 minutes',
      },
      {
        type: 'set_video_length',
        durationSeconds: 5400,
        target: 'active',
        transcript: 'start lecture 8A and video length 90 minutes',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"mini window kholo","actions":[{"intent":"app_action","action":"open_mini_window"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'app_action',
        action: 'open_mini_window',
        transcript: 'mini window kholo',
      },
    ]);
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"mini window band karo","actions":[{"intent":"app_action","action":"close_mini_window"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'app_action',
        action: 'close_mini_window',
        transcript: 'mini window band karo',
      },
    ]);
    expect(parseVoiceTranscript('Timer mini window kholo')).toEqual({
      type: 'app_action',
      action: 'open_mini_window',
    });
    expect(parseVoiceTranscript('Timer mini window band karo')).toEqual({
      type: 'app_action',
      action: 'close_mini_window',
    });

    // 3. Store persistence of videoDurationSeconds across active -> save -> resumeLastSession -> setLastSavedVideoDuration
    await useStudyStore.getState().setVoiceWakeStage('awake');
    await useStudyStore.getState().start('Graphs Lec 8A', 'Algo', t0 + 40_000);
    await useStudyStore.getState().setActiveVideoDuration(6300, t0 + 41_000);
    expect(useStudyStore.getState().activeTimer.videoDurationSeconds).toBe(6300);

    const savedWithVideo = await useStudyStore
      .getState()
      .saveAndReset(t0 + 100_000);
    expect(savedWithVideo).not.toBeNull();
    expect(savedWithVideo!.videoDurationSeconds).toBe(6300);

    // Clear 15s save undo window & test resumeLastSession preserves videoDurationSeconds
    useStudyStore.getState().clearDiscardUndo();
    const resumedVid = await useStudyStore
      .getState()
      .resumeLastSession(t0 + 110_000);
    expect(resumedVid.ok).toBe(true);
    expect(useStudyStore.getState().activeTimer.videoDurationSeconds).toBe(6300);

    // Save again and test setLastSavedVideoDuration on latest saved session
    await useStudyStore.getState().saveAndReset(t0 + 170_000);
    const updatedLast = await useStudyStore
      .getState()
      .setLastSavedVideoDuration(4800);
    expect(updatedLast).not.toBeNull();
    expect(updatedLast!.videoDurationSeconds).toBe(4800);

    // Cleanup cleanly
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('last_subject', 'General');
    useStudyStore.getState().setActiveSettingsTab('general');
    useStudyStore.getState().setActiveNavTab('focus');
    useStudyStore.getState().clearDiscardUndo();
    useStudyStore.setState({ voiceStatus: 'off', voiceWakeStage: 'off' });
  });

  test('v3.5.0 features: chapter voice intents (set_chapter, mark_chapter_done, chapter query_stats) & chained execution', async () => {
    // 1. Parse Gemini actions: set_chapter (active, last_saved, clear null), mark_chapter_done, query_stats(chapter), and chained set_tag+set_chapter+start
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"chapter linear algebra kar do","actions":[{"intent":"set_chapter","chapter":"Linear Algebra","target":"active"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_chapter',
        chapter: 'Linear Algebra',
        target: 'active',
        transcript: 'chapter linear algebra kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"pichle session ka chapter CPU Scheduling kar do","actions":[{"intent":"set_chapter","chapter":"CPU Scheduling","target":"last_saved"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_chapter',
        chapter: 'CPU Scheduling',
        target: 'last_saved',
        transcript: 'pichle session ka chapter CPU Scheduling kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"chapter hata do","actions":[{"intent":"set_chapter","chapter":null,"target":"active"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'set_chapter',
        chapter: null,
        target: 'active',
        transcript: 'chapter hata do',
      },
    ]);

    const parsedChain = parseGeminiVoiceActions(
      '{"transcript":"OS mein CPU Scheduling shuru karo","actions":[{"intent":"set_tag","tag":"OS"},{"intent":"set_chapter","chapter":"cpu scheduling","target":"active"},{"intent":"start","title":"","tag":null}]}',
      ALL_BUILTIN_TAGS,
    );
    expect(parsedChain.actions).toEqual([
      {
        type: 'set_tag',
        subject: 'OS',
        transcript: 'OS mein CPU Scheduling shuru karo',
      },
      {
        type: 'set_chapter',
        chapter: 'cpu scheduling',
        target: 'active',
        transcript: 'OS mein CPU Scheduling shuru karo',
      },
      {
        type: 'start',
        lectureName: '',
        transcript: 'OS mein CPU Scheduling shuru karo',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"linear algebra done mark kar do","actions":[{"intent":"mark_chapter_done","chapter":"Linear Algebra","done":true}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'mark_chapter_done',
        chapter: 'Linear Algebra',
        done: true,
        transcript: 'linear algebra done mark kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"linear algebra undone kar do","actions":[{"intent":"mark_chapter_done","chapter":"Linear Algebra","done":false}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'mark_chapter_done',
        chapter: 'Linear Algebra',
        done: false,
        transcript: 'linear algebra undone kar do',
      },
    ]);

    expect(
      parseGeminiVoiceActions(
        '{"transcript":"linear algebra mein kitne ghante lage","actions":[{"intent":"query_stats","scope":"chapter","chapter":"Linear Algebra"}]}',
        ALL_BUILTIN_TAGS,
      ).actions,
    ).toEqual([
      {
        type: 'query_stats',
        scope: 'chapter',
        chapter: 'Linear Algebra',
        transcript: 'linear algebra mein kitne ghante lage',
      },
    ]);

    // 2. Store end-to-end execution of chained set_tag + set_chapter + start, mark_chapter_done, and query_stats(chapter)
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');
    useStudyStore.setState({ voiceStatus: 'listening', voiceWakeStage: 'awake' });

    const t0 = Date.now() - 400_000;
    const execChain = await useStudyStore
      .getState()
      .processParsedVoiceCommands(parsedChain.actions, parsedChain.transcript, {
        ignoreEchoSuppression: true,
        nowMs: t0,
      });
    expect(execChain.result.executed).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('running');
    expect(useStudyStore.getState().activeTimer.subject).toBe('OS');
    expect(useStudyStore.getState().activeTimer.chapter).toBe('CPU Scheduling');

    // Add 15m and query active chapter stats
    await useStudyStore.getState().adjustActiveTimerByMs(15 * 60_000, t0);
    const statRes = await executeVoiceCommand(
      { type: 'query_stats', scope: 'chapter', chapter: null },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 },
    );
    expect(statRes.executed).toBe(true);
    expect(statRes.feedbackText).toContain('CPU Scheduling');
    expect(statRes.toastMessage).toContain('15m');

    // Mark active chapter done + undone
    const doneRes = await executeVoiceCommand(
      { type: 'mark_chapter_done', chapter: null, done: true },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 },
    );
    expect(doneRes.executed).toBe(true);
    const cpuChap = useStudyStore
      .getState()
      .chapters.find((c) => c.subject === 'OS' && c.name === 'CPU Scheduling');
    expect(cpuChap?.isDone).toBe(true);

    const undoneRes = await executeVoiceCommand(
      { type: 'mark_chapter_done', chapter: 'CPU Scheduling', done: false },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 },
    );
    expect(undoneRes.executed).toBe(true);
    expect(
      useStudyStore
        .getState()
        .chapters.find((c) => c.id === cpuChap?.id)?.isDone,
    ).toBe(false);

    // Cleanup cleanly
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('last_subject', 'General');
    useStudyStore.getState().clearDiscardUndo();
    useStudyStore.setState({ voiceStatus: 'off', voiceWakeStage: 'off' });
  });

  test('Step 19 voice parity: set_timer_mode, break_control, micro_break_control (Gemini, offline parser, Standby wake gate & store execution)', async () => {
    // 1. Standby wake gate strictly rejects Pomodoro / Break phrases without "Timer"
    expect(parseVoiceTranscript('switch to 50 10 pomodoro', 'timer').type).toBe(
      'ignored',
    );
    expect(parseVoiceTranscript('take a 10 minute break', 'timer').type).toBe(
      'ignored',
    );

    // 2. Wake-prefixed and Awake offline parsing
    expect(parseVoiceTranscript('timer switch to 50 10 pomodoro', 'timer')).toEqual({
      type: 'set_timer_mode',
      timerMode: 'pomodoro',
      preset: 'deep',
    });
    expect(parseVoiceTranscript('timer 90 20 ultradian', 'timer')).toEqual({
      type: 'set_timer_mode',
      timerMode: 'pomodoro',
      preset: 'ultradian',
    });
    expect(parseVoiceTranscript('timer stopwatch mode', 'timer')).toEqual({
      type: 'set_timer_mode',
      timerMode: 'stopwatch',
    });
    expect(parseVoiceTranscript('timer save and take break', 'timer')).toEqual({
      type: 'break_control',
      action: 'save_and_take_break',
    });
    expect(parseVoiceTranscript('timer extend break 5 minutes', 'timer')).toEqual({
      type: 'break_control',
      action: 'extend_break',
      minutes: 5,
    });
    expect(
      parseVoiceTranscript('timer enable micro breaks every 30 minutes', 'timer'),
    ).toEqual({
      type: 'micro_break_control',
      action: 'enable',
      intervalMinutes: 30,
    });

    // 3. Gemini multi-action JSON parsing for Step 19 intents
    const parsedGem = parseGeminiVoiceActions(
      '{"transcript":"50 10 pomodoro lagao aur micro break on karo","actions":[{"intent":"set_timer_mode","timerMode":"pomodoro","preset":"deep"},{"intent":"micro_break_control","action":"enable","intervalMinutes":20,"durationSeconds":20}]}',
      [],
    );
    expect(parsedGem.actions).toEqual([
      {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        preset: 'deep',
        transcript: '50 10 pomodoro lagao aur micro break on karo',
      },
      {
        type: 'micro_break_control',
        action: 'enable',
        intervalMinutes: 20,
        durationSeconds: 20,
        transcript: '50 10 pomodoro lagao aur micro break on karo',
      },
    ]);

    // 4. End-to-end Store Execution
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().skipBreak();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');
    useStudyStore.setState({ voiceStatus: 'listening', voiceWakeStage: 'awake' });

    const t0 = Date.now() - 200_000;
    const modeRes = await useStudyStore
      .getState()
      .processParsedVoiceCommands(parsedGem.actions, parsedGem.transcript, {
        ignoreEchoSuppression: true,
        nowMs: t0,
      });
    expect(modeRes.result.executed).toBe(true);
    expect(useStudyStore.getState().timerMode).toBe('pomodoro');
    expect(useStudyStore.getState().pomodoroConfig.focusMinutes).toBe(50);
    expect(useStudyStore.getState().microBreakConfig.enabled).toBe(true);

    const startBreakRes = await executeVoiceCommand(
      { type: 'break_control', action: 'start_break', minutes: 10 },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 },
    );
    expect(startBreakRes.executed).toBe(true);
    expect(useStudyStore.getState().activeBreak.status).toBe('running');

    const skipBreakRes = await executeVoiceCommand(
      { type: 'break_control', action: 'skip_break' },
      useStudyStore.getState(),
      { ttsEnabled: false, ignoreEchoSuppression: true, nowMs: t0 + 10_000 },
    );
    expect(skipBreakRes.executed).toBe(true);
    expect(useStudyStore.getState().activeBreak.status).toBe('idle');

    // Cleanup cleanly
    await useStudyStore
      .getState()
      .setTimerModeConfig({ timerMode: 'stopwatch' });
    await useStudyStore.getState().setMicroBreakConfig({ enabled: false });
    useStudyStore.setState({ voiceStatus: 'off', voiceWakeStage: 'off' });
  });

  test('Step 20: daily goal, zen mode, idle nudge, tts voice & Hindi reply parity respect Standby lock', async () => {
    // 1. Offline parser + bounds checks
    expect(parseVoiceTranscript('timer daily goal 6 hours', 'timer')).toEqual({
      type: 'set_daily_goal',
      minutes: 360,
    });
    expect(parseVoiceTranscript('timer zen mode on', 'timer')).toEqual({
      type: 'toggle_zen_mode',
      enabled: true,
    });
    expect(
      parseVoiceTranscript('timer snooze idle nudge 999 minutes', 'timer'),
    ).toEqual({
      type: 'idle_nudge_control',
      action: 'snooze',
      minutes: 120,
    });
    expect(
      parseVoiceTranscript('timer use madhur hindi voice', 'timer'),
    ).toEqual({
      type: 'set_tts_voice',
      voice: 'hi-IN-MadhurNeural',
    });

    // 2. Strict Standby wake-word lock rejects Step 20 intents without wake word
    expect(
      filterCommandsForStandbyWake(
        [
          { type: 'set_daily_goal', minutes: 360 },
          { type: 'toggle_zen_mode', enabled: true },
          { type: 'idle_nudge_control', action: 'disable' },
          { type: 'set_tts_voice', voice: 'hi-IN-MadhurNeural' },
        ],
        'daily goal 6 hours zen mode on idle nudge disable switch to madhur voice',
        'timer',
      ),
    ).toEqual({
      allowed: false,
      blockedReason: 'no-wake-word',
      commands: [
        {
          type: 'ignored',
          reason: 'no-wake-word',
          raw: 'daily goal 6 hours zen mode on idle nudge disable switch to madhur voice',
        },
      ],
    });

    expect(
      filterCommandsForStandbyWake(
        [{ type: 'toggle_zen_mode', enabled: true }],
        'timer zen mode on',
        'timer',
      ),
    ).toEqual({
      allowed: true,
      commands: [{ type: 'toggle_zen_mode', enabled: true }],
    });

    // 3. Gemini multi-action JSON parsing + snooze clamping
    const parsedStep20 = parseGeminiVoiceActions(
      '{"transcript":"aaj ka goal 6 ghante karo aur zen mode chalu karo","actions":[{"intent":"set_daily_goal","hours":6},{"intent":"toggle_zen_mode","enabled":true},{"intent":"idle_nudge_control","action":"snooze","minutes":200},{"intent":"set_tts_voice","voice":"hi-IN-MadhurNeural","language":"hindi"}]}',
      [],
    );
    expect(parsedStep20.actions).toEqual([
      {
        type: 'set_daily_goal',
        minutes: 360,
        transcript: 'aaj ka goal 6 ghante karo aur zen mode chalu karo',
      },
      {
        type: 'toggle_zen_mode',
        enabled: true,
        transcript: 'aaj ka goal 6 ghante karo aur zen mode chalu karo',
      },
      {
        type: 'idle_nudge_control',
        action: 'snooze',
        minutes: 120,
        transcript: 'aaj ka goal 6 ghante karo aur zen mode chalu karo',
      },
      {
        type: 'set_tts_voice',
        voice: 'hi-IN-MadhurNeural',
        language: 'hindi',
        transcript: 'aaj ka goal 6 ghante karo aur zen mode chalu karo',
      },
    ]);

    // 4. End-to-end store execution + Hindi reply formatting
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');
    await useStudyStore.getState().setSetting('tts_reply_language', 'auto');
    useStudyStore.setState({ voiceStatus: 'listening', voiceWakeStage: 'awake' });

    const t0 = Date.now() - 60_000;
    const goalRes = await executeVoiceCommand(
      { type: 'set_daily_goal', minutes: 360 },
      useStudyStore.getState(),
      {
        ttsEnabled: false,
        ignoreEchoSuppression: true,
        nowMs: t0,
        sourceTranscript: 'aaj ka goal 6 ghante kar do',
      },
    );
    expect(goalRes.executed).toBe(true);
    expect(goalRes.feedbackText).toBe('आज का गोल 6 घंटे कर दिया।');

    const zenRes = await executeVoiceCommand(
      { type: 'toggle_zen_mode', enabled: true },
      useStudyStore.getState(),
      {
        ttsEnabled: false,
        ignoreEchoSuppression: true,
        nowMs: t0 + 1000,
        sourceTranscript: 'zen mode chalu karo',
      },
    );
    expect(zenRes.executed).toBe(true);
    expect(zenRes.feedbackText).toBe('ज़ेन मोड ऑन।');
    expect(useStudyStore.getState().zenMode).toBe(true);

    const ttsRes = await executeVoiceCommand(
      {
        type: 'set_tts_voice',
        voice: 'hi-IN-MadhurNeural',
        language: 'hindi',
      },
      useStudyStore.getState(),
      {
        ttsEnabled: false,
        ignoreEchoSuppression: true,
        nowMs: t0 + 2000,
        sourceTranscript: 'switch to madhur hindi voice',
      },
    );
    expect(ttsRes.executed).toBe(true);
    expect(useStudyStore.getState().settings.tts_voice).toBe(
      'hi-IN-MadhurNeural',
    );
    expect(useStudyStore.getState().settings.tts_reply_language).toBe('hindi');

    // Cleanup cleanly
    useStudyStore.getState().setZenMode(false);
    await useStudyStore.getState().setSetting('tts_reply_language', 'auto');
    await useStudyStore.getState().setSetting('tts_voice', 'hi-IN-SwaraNeural');
    useStudyStore.setState({ voiceStatus: 'off', voiceWakeStage: 'off' });
  });

  test('v3.7.1: push_staging_log voice parity respects Standby lock and pushes saved sessions non-destructively', async () => {
    expect(
      parseVoiceTranscript('timer aaj ka log sheet mein push kar do', 'timer'),
    ).toEqual({ type: 'push_staging_log' });
    expect(
      parseVoiceTranscript("timer push today's log to sheet", 'timer'),
    ).toEqual({ type: 'push_staging_log' });

    // Strictly blocked in Standby without "timer" wake word
    expect(
      filterCommandsForStandbyWake(
        [{ type: 'push_staging_log' }],
        'aaj ka log sheet mein push kar do',
        'timer',
      ),
    ).toEqual({
      allowed: false,
      blockedReason: 'no-wake-word',
      commands: [
        {
          type: 'ignored',
          reason: 'no-wake-word',
          raw: 'aaj ka log sheet mein push kar do',
        },
      ],
    });

    const parsedGem = parseGeminiVoiceActions(
      '{"transcript":"आज का लॉग शीट में पुश कर दो","actions":[{"intent":"push_staging_log"}]}',
      [],
    );
    expect(parsedGem.actions).toEqual([
      {
        type: 'push_staging_log',
        transcript: 'आज का लॉग शीट में पुश कर दो',
      },
    ]);

    const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    let pushedArg: string | undefined = 'unset';
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        electronAPI: {
          stagingPushDate: async (dateIst?: string) => {
            pushedArg = dateIst;
            return {
              ok: true,
              date: '2026-12-13',
              sessionsPushed: 3,
              activeSessionRunning: true,
            };
          },
        },
      },
    });

    try {
      setPlatformAdapter(webFallbackAdapter);
      await useStudyStore.getState().hydrate();
      const t0 = Date.now() - 10_000;
      await useStudyStore.getState().start('Live Running Lec', 'OS', t0);
      await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');

      const res = await executeVoiceCommand(
        { type: 'push_staging_log' },
        useStudyStore.getState(),
        {
          ttsEnabled: false,
          ignoreEchoSuppression: true,
          sourceTranscript: 'आज का लॉग शीट में पुश कर दो',
        },
      );
      expect(res.executed).toBe(true);
      expect(pushedArg).toBeUndefined();
      expect(res.feedbackText).toBe('आज के 3 सेशन शीट में पुश कर दिए।');
      expect(res.toastMessage).toContain('active timer running');
      expect(useStudyStore.getState().activeTimer.status).toBe('running');

      await useStudyStore.getState().resetTimer();
    } finally {
      if (origWindowDesc) {
        Object.defineProperty(globalThis, 'window', origWindowDesc);
      } else {
        delete (globalThis as Record<string, unknown>).window;
      }
    }
  });

  test('v3.7.2: persistent 2-slot undoVault, voice undo_discard fallback, and strict discard guard', async () => {
    // 1. Strict anti-accidental-discard guard (offline parser + Gemini client guard)
    expect(parseVoiceTranscript('timer theek hai jo ho rahi hai')).toEqual({
      type: 'ignored',
      reason: 'unrecognized',
      raw: 'timer theek hai jo ho rahi hai',
    });
    expect(parseVoiceTranscript('timer rehne do')).toEqual({
      type: 'ignored',
      reason: 'unrecognized',
      raw: 'timer rehne do',
    });
    expect(parseVoiceTranscript('timer chhod do')).toEqual({
      type: 'ignored',
      reason: 'unrecognized',
      raw: 'timer chhod do',
    });
    expect(parseVoiceTranscript('timer delete the session')).toEqual({
      type: 'discard',
    });
    expect(parseVoiceTranscript('timer last undo kar do')).toEqual({
      type: 'undo_discard',
    });
    expect(parseVoiceTranscript('timer discarded session wapas lao')).toEqual({
      type: 'undo_discard',
    });

    // Even if Gemini hallucinates discard on casual Hindi filler, hard code guard rejects it
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"theek hai jo ho rahi hai","actions":[{"intent":"discard"}]}',
        [],
      ).actions[0].type,
    ).toBe('ignored');
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"rehne do","actions":[{"intent":"discard"}]}',
        [],
      ).actions[0].type,
    ).toBe('ignored');

    // 2. Persistent 2-slot undoVault: holds max 2, evicts oldest, survives >15s window & re-hydration
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');

    const t0 = 1_760_000_000_000;

    // Session 1 -> discarded (10m)
    await useStudyStore.getState().start('Oldest Session', 'EM', t0);
    await useStudyStore.getState().discardWithUndo(t0 + 600_000);

    // Session 2 -> discarded (20m, with chapter + video length + 90s subtracted)
    await useStudyStore.getState().start('Lecture 4C', 'OS', t0 + 700_000);
    await useStudyStore.getState().setActiveChapter('Deadlocks', t0 + 701_000);
    await useStudyStore.getState().setActiveVideoDuration(3600, t0 + 702_000);
    await useStudyStore.getState().adjustActiveTimerByMs(-90_000, t0 + 1_900_000);
    await useStudyStore.getState().discardWithUndo(t0 + 1_990_000);

    // Session 3 -> discarded (40m) => pushes Session 1 out (max length = 2)
    await useStudyStore.getState().start('Lecture 5D', 'DBMS', t0 + 2_000_000);
    await useStudyStore.getState().discardWithUndo(t0 + 4_400_000);

    expect(useStudyStore.getState().undoVault).toHaveLength(2);
    expect(useStudyStore.getState().undoVault.map((u) => u.title)).toEqual([
      'Lecture 5D',
      'Lecture 4C',
    ]);

    // Simulated app restart (fresh hydrate) + transient 15s toast expired -> undoVault MUST remain intact!
    await useStudyStore.getState().hydrate();
    useStudyStore.getState().clearDiscardUndo();
    expect(useStudyStore.getState().undoVault).toHaveLength(2);

    // Refuse overwriting an active running session with elapsed > 0
    await useStudyStore.getState().start('Live Focus', 'C', t0 + 5_000_000);
    const blocked = await useStudyStore
      .getState()
      .restoreFromUndoVault(undefined, t0 + 5_060_000);
    expect(blocked).toEqual({
      ok: false,
      reason: 'active_session_exists',
      message: 'Save or discard the current session first.',
    });

    // Clear active timer cleanly, then voice undo_discard well after 15s recovers Slot 1 ('Lecture 5D') paused
    await useStudyStore.getState().resetTimer(t0 + 5_070_000);
    const voiceRestore1 = await executeVoiceCommand(
      { type: 'undo_discard' },
      useStudyStore.getState(),
      {
        ttsEnabled: false,
        ignoreEchoSuppression: true,
        nowMs: t0 + 5_200_000,
        sourceTranscript: 'last undo kar do',
      },
    );
    expect(voiceRestore1.executed).toBe(true);
    expect(voiceRestore1.feedbackText).toContain('Lecture 5D');
    expect(voiceRestore1.feedbackText).toContain('40m');
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lecture 5D');
    expect(useStudyStore.getState().activeTimer.accumulatedMs).toBe(2_400_000);
    expect(useStudyStore.getState().undoVault).toHaveLength(1);

    // Clear again, then recover Slot 2 ('Lecture 4C') with all metadata + subtractedSeconds intact
    await useStudyStore.getState().resetTimer(t0 + 5_210_000);
    const restore2 = await useStudyStore
      .getState()
      .restoreFromUndoVault(undefined, t0 + 5_220_000);
    expect(restore2.ok).toBe(true);
    expect(useStudyStore.getState().activeTimer.status).toBe('paused');
    expect(useStudyStore.getState().activeTimer.lectureName).toBe('Lecture 4C');
    expect(useStudyStore.getState().activeTimer.subject).toBe('OS');
    expect(useStudyStore.getState().activeTimer.chapter).toBe('Deadlocks');
    expect(useStudyStore.getState().activeTimer.videoDurationSeconds).toBe(3600);
    expect(useStudyStore.getState().activeTimer.subtractedSeconds).toBe(90);
    expect(useStudyStore.getState().undoVault).toHaveLength(0);
  });

  test('v3.7.3: discard-and-quit hides to Tray Standby without killing mic, wake activates main vs mini cleanly, echo-mute self-clears, and ensureAudioAlive resumes suspended AudioContext when hidden', async () => {
    // 1. Offline & Gemini parsing for "Timer discard and quit" and "Timer quit"
    expect(parseVoiceCommands('Timer discard and quit', 'timer')).toEqual([
      { type: 'wake' },
      { type: 'discard' },
      { type: 'hide_window' },
    ]);
    expect(parseVoiceTranscript('Timer quit', 'timer')).toEqual({
      type: 'hide_window',
    });
    expect(parseVoiceTranscript('Timer band karo', 'timer')).toEqual({
      type: 'hide_window',
    });
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"Timer discard and quit","actions":[{"intent":"wake"},{"intent":"discard"},{"intent":"mic_off"}]}',
        [],
      ).actions,
    ).toEqual([
      { type: 'wake', transcript: 'Timer discard and quit' },
      { type: 'discard', transcript: 'Timer discard and quit' },
      { type: 'hide_window', transcript: 'Timer discard and quit' },
    ]);
    expect(
      parseGeminiVoiceActions('{"transcript":"quit","actions":[{"intent":"quit"}]}', [])
        .actions,
    ).toEqual([{ type: 'hide_window', transcript: 'quit' }]);

    // HybridVoiceStateMachine immediately returns to standby on hide_window chains
    const sm = new HybridVoiceStateMachine({
      initialMode: 'auto',
      initialIsOnline: true,
    });
    sm.setWakeStage('awake');
    const stageAfterHide = sm.applyRecognizedCommandStage([
      { type: 'wake' },
      { type: 'discard' },
      { type: 'hide_window' },
    ]);
    expect(stageAfterHide).toBe('standby');
    expect(sm.getWakeStage()).toBe('standby');
    sm.dispose();

    // 2. Store lifecycle: "Timer discard and quit" -> saves undoVault + hides to Tray Standby + keeps mic listening; subsequent "Timer" activates window
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('voice_tts_enabled', 'false');

    let hideToTrayCalls = 0;
    let confirmQuitCalls = 0;
    let wakeActivateCalls = 0;
    const prevWindow = (globalThis as any).window;
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');

    try {
      (globalThis as any).window = {
        electronAPI: {
          appHideToTrayFromVoice: async () => {
            hideToTrayCalls += 1;
            return { ok: true };
          },
          confirmQuit: async () => {
            confirmQuitCalls += 1;
          },
          appVoiceWakeActivate: async () => {
            wakeActivateCalls += 1;
            return { mode: 'main', revealedMini: false, revealedMain: true };
          },
          appRevealFromVoice: async () => {
            wakeActivateCalls += 1;
            return { mode: 'main', revealedMini: false, revealedMain: true };
          },
        },
      };

      const t0 = 1_760_100_000_000;
      await useStudyStore.getState().start('Lec 6A', 'OS', t0);
      useStudyStore.setState({
        activeTimer: {
          ...useStudyStore.getState().activeTimer,
          status: 'paused',
          startedAtEpochMs: null,
          accumulatedMs: 300_000,
        },
        voiceStatus: 'listening',
        voiceWakeStage: 'standby',
      });

      await useStudyStore
        .getState()
        .processVoiceTranscript('Timer discard and quit', {
          ignoreEchoSuppression: true,
        });

      const afterQuit = useStudyStore.getState();
      expect(hideToTrayCalls).toBe(1);
      expect(confirmQuitCalls).toBe(0);
      expect(afterQuit.activeTimer.status).toBe('idle');
      expect(afterQuit.undoVault).toHaveLength(1);
      expect(afterQuit.undoVault[0].title).toBe('Lec 6A');
      expect(afterQuit.voiceStatus).toBe('listening');
      expect(afterQuit.voiceWakeStage).toBe('standby');

      // Now simulate subsequent bare wake word "Timer" from Tray Standby
      await useStudyStore
        .getState()
        .processVoiceTranscript('Timer', { ignoreEchoSuppression: true });

      expect(useStudyStore.getState().voiceWakeStage).toBe('awake');
      expect(wakeActivateCalls).toBe(1);

      // 3. Pure Case A vs Case B wake activation decisions
      expect(
        decideVoiceWakeWindowAction({
          isMainVisible: false,
          isMiniVisible: false,
        }),
      ).toEqual({
        action: 'reveal_main',
        mode: 'main',
        revealedMini: false,
        revealedMain: true,
      });
      expect(
        decideVoiceWakeWindowAction({
          isMainVisible: false,
          isMiniVisible: true,
        }),
      ).toEqual({
        action: 'keep_mini',
        mode: 'mini',
        revealedMini: false,
        revealedMain: false,
      });
      expect(
        decideVoiceWakeWindowAction({
          isMainVisible: true,
          isMiniVisible: false,
        }),
      ).toEqual({
        action: 'noop',
        mode: 'main',
        revealedMini: false,
        revealedMain: false,
      });

      // 4. Echo-mute failsafe unmutes cleanly if TTS onended never fires
      resetTtsSuppression();
      const muteEvents: boolean[] = [];
      registerPlaybackMuteHandler((muted) => {
        muteEvents.push(muted);
      });
      suppressVoiceForMs(5000);
      expect(isSpeaking()).toBe(true);
      beginPlaybackMute(35);
      expect(muteEvents).toEqual([true]);

      await new Promise((resolve) => setTimeout(resolve, 65));
      expect(muteEvents).toEqual([true, false]);
      expect(isSpeaking()).toBe(false);

      // 5. AudioContext suspended recovery while document.hidden === true
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: { hidden: true, visibilityState: 'hidden' },
      });
      let resumeCalls = 0;
      const fakeAudioCtx: { state: string; resume: () => Promise<void> } = {
        state: 'suspended',
        resume: async () => {
          resumeCalls += 1;
          fakeAudioCtx.state = 'running';
        },
      };
      const vad = new SileroVadEngine();
      (vad as any).running = true;
      (vad as any).audioCtx = fakeAudioCtx;
      (vad as any).mediaStream = {
        getAudioTracks: () => [{ readyState: 'live', muted: false }],
      };

      const aliveRes = await vad.ensureAudioAlive(t0 + 1000);
      expect((globalThis as any).document.hidden).toBe(true);
      expect(resumeCalls).toBe(1);
      expect(fakeAudioCtx.state).toBe('running');
      expect(aliveRes).toEqual({ resumedAudio: true, needsRestart: false });

      // Ended / prolonged-muted tracks flag recovery cleanly
      const endedRes = await ensureAudioPipelineAlive({
        audioCtx: fakeAudioCtx,
        mediaStream: {
          getAudioTracks: () => [{ readyState: 'ended', muted: false }],
        },
      });
      expect(endedRes.needsRestart).toBe(true);
    } finally {
      await useStudyStore.getState().sleepVoiceToStandby();
      resetTtsSuppression();
      registerPlaybackMuteHandler(null);
      useStudyStore.getState().clearDiscardUndo();
      if (prevWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWindow;
      }
      if (prevDocDesc) {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      } else {
        delete (globalThis as any).document;
      }
    }
  });

  test('v3.7.4: Local Wake Gate saves 100% of Standby Gemini calls, Multi-Key pool rotates cleanly on 429, and send_to_back works cleanly', async () => {
    // 1. Pure classifier: ignore non-wake, bare timer -> wake_only, one-shot/Hindi tail -> wake_and_forward, active 15s undo -> undo_local
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'the derivative of x squared is two x',
        speechDurationMs: 1800,
        wakeWord: 'timer',
        canUndoDiscard: false,
      }),
    ).toEqual({ action: 'ignore' });

    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.2, end: 0.65 }],
        speechDurationMs: 450,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_only', wakeTranscript: 'timer' });

    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer pause',
        speechDurationMs: 900,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_and_forward', wakeTranscript: 'timer pause' });

    // Hindi trailing speech after "timer" produces [unk] tokens + speech tail >= 350ms
    const twoSecSpeech = new Float32Array(32000);
    twoSecSpeech.fill(0.05, 3000, 26000); // active speech through 1.625s
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer [unk] [unk]',
        words: [{ word: 'timer', start: 0.2, end: 0.6 }],
        pcm16k: twoSecSpeech,
        speechDurationMs: 1400,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_and_forward', wakeTranscript: 'timer' });

    expect(
      classifyStandbyWakeUtterance({
        rawText: 'undo',
        speechDurationMs: 400,
        wakeWord: 'timer',
        canUndoDiscard: true,
      }),
    ).toEqual({ action: 'undo_local' });

    // 2. End-to-end HybridVoiceController Standby gate: 0 Gemini calls on non-wake, bare wake, and 15s undo; forwards original WAV on one-shot command
    const ctrl = new ElectronHybridVoiceController();
    (ctrl as any).sm.updateConfig({
      mode: 'auto',
      geminiConfigured: true,
      sileroReady: true,
      voskReady: true,
      isOnline: true,
    });

    let geminiCalls = 0;
    const emittedEvents: any[] = [];
    const prevWin = (globalThis as any).window;
    let wakeStageState: 'off' | 'standby' | 'awake' = 'standby';
    let canUndoFlag = false;
    let localScriptedResult = { rawText: '', text: '', words: [] as any[] };
    let localShouldThrow = false;

    try {
      (globalThis as any).window = {
        electronAPI: {
          voiceGeminiInterpret: async (req: any) => {
            geminiCalls += 1;
            expect(req.wavBase64).toBe('T1JJR19XQVZfUExBWQ==');
            return {
              ok: true,
              rawText: JSON.stringify({
                transcript: 'timer lecture 5D set kar do',
                actions: [
                  { intent: 'wake' },
                  { intent: 'rename', title: 'Lecture 5D', tag: null },
                ],
              }),
              latencyMs: 120,
            };
          },
        },
      };

      const startCtx = {
        wakeWord: 'timer',
        localWakeGateEnabled: true,
        tags: [{ code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' }],
        transcribeWakeGateFn: async () => {
          if (localShouldThrow) {
            throw new Error('Vosk worker unavailable');
          }
          return localScriptedResult;
        },
        getCommandContext: () => ({
          wakeStage: wakeStageState,
          activeTimer: {
            status: 'running' as const,
            lectureName: '',
            subject: 'OS',
            netMinutes: 5,
          },
          tags: [{ code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' }],
          canUndoDiscard: canUndoFlag,
        }),
      };

      // (a) Background lecture audio -> 0 Gemini calls
      localScriptedResult = {
        rawText: 'operating system paging concept',
        text: 'operating system paging concept',
        words: [],
      };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(16000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 1200,
          speechDurationMs: 1100,
        },
        startCtx,
        (ev) => emittedEvents.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(0);

      // (b) Standalone "timer" -> wakes to awake locally with 0 Gemini calls
      emittedEvents.length = 0;
      localScriptedResult = {
        rawText: 'timer',
        text: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.5 }],
      };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(12000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 750,
          speechDurationMs: 420,
        },
        startCtx,
        (ev) => emittedEvents.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(0);
      expect(emittedEvents.some((e) => e.type === 'command' && e.command?.type === 'wake')).toBe(true);
      expect(ctrl.getSnapshot().wakeStage).toBe('awake');
      expect(ctrl.getSnapshot().localWakeGateState).toBe('active');

      // Reset to standby cleanly, then test (c) 15s Undo local with 0 Gemini calls
      ctrl.setStage('standby');
      canUndoFlag = true;
      emittedEvents.length = 0;
      localScriptedResult = { rawText: 'undo', text: 'undo', words: [] };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(8000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 500,
          speechDurationMs: 380,
        },
        startCtx,
        (ev) => emittedEvents.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(0);
      expect(emittedEvents.some((e) => e.type === 'command' && e.command?.type === 'undo_discard')).toBe(true);

      // (d) One-shot "timer lecture 5D set kar do" -> forwards exact WAV to Gemini
      canUndoFlag = false;
      emittedEvents.length = 0;
      localScriptedResult = {
        rawText: 'timer [unk] five [unk]',
        text: 'timer five',
        words: [{ word: 'timer', start: 0.1, end: 0.45 }],
      };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: twoSecSpeech,
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 2000,
          speechDurationMs: 1500,
        },
        startCtx,
        (ev) => emittedEvents.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(1);
      expect(
        emittedEvents.some(
          (e) =>
            e.type === 'command' &&
            e.commands?.some((c: any) => c.type === 'rename' && c.lectureName === 'Lecture 5D'),
        ),
      ).toBe(true);

      // (e) Vosk failure gracefully falls back to Gemini Standby gate
      ctrl.setStage('standby');
      localShouldThrow = true;
      emittedEvents.length = 0;
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(12000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 750,
          speechDurationMs: 420,
        },
        startCtx,
        (ev) => emittedEvents.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(2);
      expect(ctrl.getSnapshot().localWakeGateState).toBe('fallback');
    } finally {
      await ctrl.stop();
      if (prevWin === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWin;
      }
    }

    // 3. Multi-Key Pool migration + 429 retry delay parsing + seamless key/model rotation
    expect(parseGeminiRetryDelayMs('Quota exceeded. Please retry in 17h19m15.32s')).toEqual({
      delayMs: 17 * 3_600_000 + 19 * 60_000 + 15_320,
      isDailyQuota: true,
    });
    expect(parseGeminiRetryDelayMs('Rate limit. Please retry in 45s')).toEqual({
      delayMs: 60_000,
      isDailyQuota: false,
    });

    const storeMap = new Map<string, string>();
    storeMap.set(
      GEMINI_KEY_SETTING,
      `b64:${Buffer.from('AIzaLegacyKeyOne111', 'utf8').toString('base64')}`,
    );
    const poolHooks: GeminiBridgeDbHooks = {
      getSetting: (k) => storeMap.get(k) ?? null,
      setSetting: (k, v) => {
        storeMap.set(k, v);
      },
      deleteSetting: (k) => {
        storeMap.delete(k);
      },
    };

    const tBase = 1_760_200_000_000;
    const migratedPool = getGeminiApiKeyPool(poolHooks, tBase);
    expect(migratedPool).toHaveLength(1);
    expect(migratedPool[0].label).toBe('Key 1');
    expect(migratedPool[0].maskedKey).toBe('AIza...e111');
    expect(migratedPool[0].status).toBe('active');

    // Duplicate check rejects exact same key cleanly
    const dupRes = addGeminiApiKeyToPool(
      poolHooks,
      { apiKey: 'AIzaLegacyKeyOne111', label: 'Dup' },
      tBase,
    );
    expect(dupRes.ok).toBe(false);
    expect(dupRes.duplicate).toBe(true);

    // Add Key 2 cleanly without overwriting Key 1
    const added2 = addGeminiApiKeyToPool(
      poolHooks,
      { apiKey: 'AIzaSecondProject222', label: 'Backup Key' },
      tBase,
    );
    expect(added2.ok).toBe(true);
    expect(added2.pool).toHaveLength(2);
    expect(added2.pool.map((p) => p.label)).toEqual(['Key 1', 'Backup Key']);

    // Key 1 returns 429 daily quota ("Please retry in 17h19m15s"); same utterance immediately rotates & succeeds on Key 2!
    const routeCalls: Array<{ key: string | null; url: string }> = [];
    const rotateFetch: GeminiFetchLike = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const apiKey = new Headers(init?.headers).get('x-goog-api-key');
      routeCalls.push({ key: apiKey, url });
      if (apiKey === 'AIzaLegacyKeyOne111') {
        return new Response(
          JSON.stringify({
            error: {
              message:
                'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests. Please retry in 17h19m15s.',
            },
          }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '{"transcript":"pause","actions":[{"intent":"pause"}]}' }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as GeminiFetchLike;

    const rotRes = await interpretAudioWithGemini(
      poolHooks,
      {
        wavBase64: 'UklGRg==',
        wakeWord: 'timer',
        wakeStage: 'awake',
        activeTimer: { status: 'running', lectureName: 'Lec 1', subject: 'OS', netMinutes: 5 },
        tags: [],
      },
      { fetchImpl: rotateFetch, retryDelayMs: 0, nowMs: tBase },
    );
    expect(rotRes.ok).toBe(true);
    expect(routeCalls.map((c) => c.key)).toEqual([
      'AIzaLegacyKeyOne111',
      'AIzaSecondProject222',
    ]);

    const poolAfter429 = getGeminiApiKeyPool(poolHooks, tBase + 1000);
    expect(poolAfter429[0].status).toBe('cooldown');
    expect(poolAfter429[0].cooldownUntilMs).toBeGreaterThan(tBase + 17 * 3_600_000);
    expect(poolAfter429[1].status).toBe('active');

    // If Key 2 ALSO returns 429 on primary model, same utterance rotates to fallback model (gemini-2.5-flash-lite)
    routeCalls.length = 0;
    const modelRotateFetch: GeminiFetchLike = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const apiKey = new Headers(init?.headers).get('x-goog-api-key');
      routeCalls.push({ key: apiKey, url });
      if (url.includes('gemini-3.5-flash-lite')) {
        return new Response(
          JSON.stringify({ error: { message: 'Quota exceeded. Please retry in 2h0m0s.' } }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '{"transcript":"resume","actions":[{"intent":"resume"}]}' }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as GeminiFetchLike;

    const modelRotRes = await interpretAudioWithGemini(
      poolHooks,
      {
        wavBase64: 'UklGRg==',
        wakeWord: 'timer',
        wakeStage: 'awake',
        activeTimer: { status: 'paused', lectureName: 'Lec 1', subject: 'OS', netMinutes: 5 },
        tags: [],
      },
      { fetchImpl: modelRotateFetch, retryDelayMs: 0, nowMs: tBase + 2000 },
    );
    expect(modelRotRes.ok).toBe(true);
    expect(modelRotRes.usedModel).toBe('gemini-2.5-flash-lite');
    expect(routeCalls.length).toBe(2);

    // Manual reset & remove work cleanly
    const resetPool = resetGeminiKeyCooldowns(poolHooks, tBase + 1000);
    expect(resetPool[0].status).not.toBe('cooldown');
    const remRes = removeGeminiApiKeyFromPool(poolHooks, resetPool[0].id, tBase + 1000);
    expect(remRes.pool).toHaveLength(1);

    // 4. send_to_back voice parser + Gemini + execution + Standby gating
    expect(parseVoiceTranscript('back pe chale jao', 'timer')).toEqual({
      type: 'ignored',
      reason: 'no-wake-word',
      raw: 'back pe chale jao',
    });
    expect(parseVoiceTranscript('Timer back pe chale jao', 'timer')).toEqual({
      type: 'send_to_back',
    });
    expect(
      parseVoiceTranscript('peeche jao', 'timer', [], { allowWithoutWakeWord: true }),
    ).toEqual({ type: 'send_to_back' });
    expect(
      parseVoiceTranscript('Timer send to back', 'timer'),
    ).toEqual({ type: 'send_to_back' });
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"peeche bhej do","actions":[{"intent":"send_to_back"}]}',
        [],
      ).actions,
    ).toEqual([{ type: 'send_to_back', transcript: 'peeche bhej do' }]);

    let sentToBackCalls = 0;
    const prevWinBack = (globalThis as any).window;
    try {
      (globalThis as any).window = {
        electronAPI: {
          appSendWindowToBack: async () => {
            sentToBackCalls += 1;
            return { ok: true, target: 'main' };
          },
        },
      };
      const execBack = await executeVoiceCommand(
        { type: 'send_to_back' },
        useStudyStore.getState(),
        { ttsEnabled: false, ignoreEchoSuppression: true, sourceTranscript: 'peeche jao' },
      );
      expect(execBack.executed).toBe(true);
      expect(sentToBackCalls).toBe(1);
    } finally {
      if (prevWinBack === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWinBack;
      }
    }

    // Confirm Timer discard and quit still parses to [wake, discard, hide_window]
    expect(parseVoiceCommands('Timer discard and quit', 'timer')).toEqual([
      { type: 'wake' },
      { type: 'discard' },
      { type: 'hide_window' },
    ]);
  });

  test('v3.7.5 features: 3-token Vosk wake grammar, persistent recognizer reuse, minimize_window separation, taskbar wake & ensureAudioAlive recovery', async () => {
    // 1. Balanced Standby wake grammar with distractor rivals (< 35 tokens)
    expect(STANDBY_WAKE_GATE_TIMEOUT_MS).toBe(1500);
    const defaultGrammar = JSON.parse(buildStandbyWakeGrammar('timer')) as string[];
    expect(defaultGrammar.slice(0, 3)).toEqual(['timer', 'undo', '[unk]']);
    expect(defaultGrammar.length).toBeGreaterThanOrEqual(28);
    expect(defaultGrammar).toContain('morning');
    expect(defaultGrammar).toContain('laptop');
    expect(defaultGrammar).toContain('dinner');
    expect(defaultGrammar).toContain('water');
    // Hyper-confusable "time"/"tired"/"tight" distractors must stay excluded so "Timer start" is never swallowed
    expect(defaultGrammar).not.toContain('time');
    expect(defaultGrammar).not.toContain('tired');
    expect(defaultGrammar).not.toContain('tight');
    const customGrammarJson = buildStandbyWakeGrammar('  Jarvis ');
    const customGrammar = JSON.parse(customGrammarJson) as string[];
    expect(customGrammar.slice(0, 3)).toEqual(['jarvis', 'undo', '[unk]']);

    // 2. Persistent single KaldiRecognizer reuse, busy drop & 2-strike timeout recovery
    let createdCount = 0;
    let removedCount = 0;
    let acceptCalls = 0;
    let mode: 'immediate' | 'hang' | 'hang_once' = 'immediate';
    let lastCreatedRecognizer: (EventTarget & {
      setWords: (v: boolean) => void;
      acceptWaveformFloat: (pcm: Float32Array, sr: number) => void;
      retrieveFinalResult: () => void;
      remove: () => void;
    }) | null = null;

    class MockWakeRecognizer extends EventTarget {
      setWords(_v: boolean) {}
      acceptWaveformFloat(_pcm: Float32Array, _sr: number) {
        acceptCalls += 1;
      }
      retrieveFinalResult() {
        if (mode === 'hang' || mode === 'hang_once') {
          if (mode === 'hang_once') mode = 'immediate';
          return;
        }
        queueMicrotask(() => {
          this.dispatchEvent(
            new CustomEvent('result', {
              detail: {
                result: {
                  text: 'timer [unk]',
                  result: [
                    { word: 'timer', start: 0.1, end: 0.45 },
                    { word: '[unk]', start: 0.6, end: 1.05 },
                  ],
                },
              },
            }),
          );
        });
      }
      remove() {
        removedCount += 1;
      }
    }

    const mockModel = {
      KaldiRecognizer: function (_sr: number, _grammar?: string) {
        createdCount += 1;
        lastCreatedRecognizer = new MockWakeRecognizer();
        return lastCreatedRecognizer;
      } as any,
    } as any;

    setStandbyWakeModelLoaderForTest(async () => mockModel);

    try {
      const grammarJson = buildStandbyWakeGrammar('timer');
      const pcm = new Float32Array(8000);

      // Call 1 + Call 2 reuse exact same single KaldiRecognizer instance
      const r1 = await transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        grammarJson,
        1500,
      );
      expect(r1.text).toBe('timer');
      expect(r1.rawText).toBe('timer [unk]');
      expect(createdCount).toBe(1);
      expect(removedCount).toBe(0);

      const r2 = await transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        grammarJson,
        1500,
      );
      expect(r2.text).toBe('timer');
      expect(createdCount).toBe(1);
      expect(removedCount).toBe(0);
      expect(getStandbyWakeRecognizerDebugInfo().hasCachedRecognizer).toBe(true);

      // Changing wake grammar removes previous recognizer cleanly (zero leak) and creates 1 new one
      const r3 = await transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        customGrammarJson,
        1500,
      );
      expect(r3.text).toBe('timer');
      expect(createdCount).toBe(2);
      expect(removedCount).toBe(1);

      // Concurrent call while first is pending drops immediately with skippedBusy
      mode = 'hang_once';
      const firstHanging = transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        customGrammarJson,
        50,
      );
      // Let microtask acquire model & set wakeGateInFlight before firing 2nd call
      await new Promise((r) => setTimeout(r, 5));
      const busyDropped = await transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        customGrammarJson,
        50,
      );
      expect(busyDropped.skippedBusy).toBe(true);
      expect(acceptCalls).toBe(4);

      // First timeout resolves timedOut without destroying recognizer
      const timedOut1 = await firstHanging;
      expect(timedOut1.timedOut).toBe(true);
      expect(removedCount).toBe(1);

      // Consecutive second timeout on a stuck worker frees recognizer & rejects so standby reloads cleanly
      mode = 'hang';
      let timeoutRejectedMsg = '';
      try {
        await transcribeStandbyWakeGateWithVosk(
          'http://127.0.0.1/mock.tar.gz',
          pcm,
          customGrammarJson,
          40,
        );
      } catch (err) {
        timeoutRejectedMsg = err instanceof Error ? err.message : String(err);
      }
      expect(timeoutRejectedMsg).toMatch(/timed out twice/i);
      expect(removedCount).toBe(2);
      expect(getStandbyWakeRecognizerDebugInfo().hasCachedRecognizer).toBe(false);
    } finally {
      releaseStandbyWakeRecognizer();
      setStandbyWakeModelLoaderForTest(null);
      resetWakeGateCircuitBreaker();
    }

    // 3. One-shot "timer [unk]" word timing vs bare "timer"
    const quietPcm = new Float32Array(16000);
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        wakeWord: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.5 }],
        pcm16k: quietPcm,
      }),
    ).toEqual({ action: 'wake_only', wakeTranscript: 'timer' });
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer [unk]',
        wakeWord: 'timer',
        words: [
          { word: 'timer', start: 0.1, end: 0.5 },
          { word: '[unk]', start: 0.6, end: 1.0 },
        ],
        pcm16k: quietPcm,
      }),
    ).toEqual({ action: 'wake_and_forward', wakeTranscript: 'timer' });

    // 4. Separate minimize_window vs hide_window in local parser, Gemini parser & executor
    expect(parseVoiceCommands('Timer minimize', 'timer')).toEqual([
      { type: 'minimize_window' },
    ]);
    expect(
      parseVoiceTranscript('minimize kar do', 'timer', [], { allowWithoutWakeWord: true }),
    ).toEqual({ type: 'minimize_window' });
    expect(
      parseVoiceTranscript('मिनिमाइज़ कर दो', 'timer', [], { allowWithoutWakeWord: true }),
    ).toEqual({ type: 'minimize_window' });
    expect(
      parseVoiceTranscript('window minimize karo', 'timer', [], { allowWithoutWakeWord: true }),
    ).toEqual({ type: 'minimize_window' });
    expect(
      parseVoiceTranscript('chota kar do', 'timer', [], { allowWithoutWakeWord: true }),
    ).toEqual({ type: 'minimize_window' });
    expect(parseVoiceCommands('Timer tray mein chhupa do', 'timer')).toEqual([
      { type: 'hide_window' },
    ]);
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"minimize kar do","actions":[{"intent":"minimize_window"}]}',
        [],
      ).actions,
    ).toEqual([{ type: 'minimize_window', transcript: 'minimize kar do' }]);
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"minimize","actions":[{"intent":"hide_window"}]}',
        [],
      ).actions,
    ).toEqual([{ type: 'minimize_window', transcript: 'minimize' }]);
    expect(
      parseGeminiVoiceActions(
        '{"transcript":"minimize to tray","actions":[{"intent":"hide_window"}]}',
        [],
      ).actions,
    ).toEqual([{ type: 'hide_window', transcript: 'minimize to tray' }]);

    let minimizeCalls = 0;
    let hideCalls = 0;
    const prevWinMin = (globalThis as any).window;
    (globalThis as any).window = {
      electronAPI: {
        appMinimizeFromVoice: async () => {
          minimizeCalls += 1;
          return { ok: true, mode: 'mini' };
        },
        appHideToTrayFromVoice: async () => {
          hideCalls += 1;
          return { ok: true };
        },
      },
    };
    try {
      const execMin = await executeVoiceCommand(
        { type: 'minimize_window' },
        useStudyStore.getState(),
        { ttsEnabled: false, ignoreEchoSuppression: true, sourceTranscript: 'minimize' },
      );
      expect(execMin.executed).toBe(true);
      expect(minimizeCalls).toBe(1);
      expect(hideCalls).toBe(0);
    } finally {
      if (prevWinMin === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWinMin;
      }
    }

    // 5. decideVoiceWakeWindowAction restores minimized main window cleanly
    expect(
      decideVoiceWakeWindowAction({
        isMainVisible: false,
        isMiniVisible: false,
        isMainMinimized: true,
      }),
    ).toEqual({
      action: 'reveal_main',
      mode: 'main',
      revealedMini: false,
      revealedMain: true,
    });
    expect(
      decideVoiceWakeWindowAction({
        isMainVisible: true,
        isMiniVisible: false,
        isMainMinimized: true,
      }),
    ).toEqual({
      action: 'reveal_main',
      mode: 'main',
      revealedMini: false,
      revealedMain: true,
    });
    expect(
      decideVoiceWakeWindowAction({
        isMainVisible: false,
        isMiniVisible: true,
        isMainMinimized: true,
      }),
    ).toEqual({
      action: 'keep_mini',
      mode: 'mini',
      revealedMini: false,
      revealedMain: false,
    });

    // 6. Status emit dedup + ensureAudioAlive() unstuck playbackMuted & resumes VAD
    const ctrl = new ElectronHybridVoiceController();
    let emitCount = 0;
    const unsub = ctrl.subscribeStatus(() => {
      emitCount += 1;
    });
    expect(emitCount).toBe(1);
    (ctrl as any).sm.updateConfig({ mode: 'offline' });
    const afterChange = emitCount;
    expect(afterChange).toBeGreaterThanOrEqual(2);
    (ctrl as any).sm.updateConfig({ mode: 'offline' });
    expect(emitCount).toBe(afterChange);
    unsub();

    let muteCleared = false;
    let aliveCalled = false;
    (ctrl as any).active = true;
    (ctrl as any).vad = {
      isPlaybackMuted: () => true,
      setPlaybackMuted: (muted: boolean) => {
        if (!muted) muteCleared = true;
      },
      ensureAudioAlive: async () => {
        aliveCalled = true;
        return { resumedAudio: true, needsRestart: false };
      },
    };
    resetTtsSuppression();
    const aliveRes = await ctrl.ensureAudioAlive();
    expect(muteCleared).toBe(true);
    expect(aliveCalled).toBe(true);
    expect(aliveRes.resumedAudio).toBe(true);
  });

  test('v3.8.1 freeze prevention: Silero ONNX tensor disposal + single-flight busy-drop, and Vosk wake gate 3-in-5m circuit breaker + worker termination', async () => {
    // 1. SileroVadEngine disposes inputTensor, outputs.output, and superseded stateN on every frame + drops busy overlapping frames
    const engine = new SileroVadEngine();
    const disposedIds: string[] = [];
    const makeTensor = (id: string, val = 0.05) => ({
      data: new Float32Array([val]),
      dispose: () => {
        disposedIds.push(id);
      },
    });

    let frameRunCount = 0;
    let resolveSlowRun!: () => void;
    let slowRunStarted = false;
    let useSlowRun = false;

    (engine as any).running = true;
    (engine as any).srTensor = makeTensor('sr');
    (engine as any).vadState = makeTensor('state-0');
    (engine as any).session = {
      run: async ({ input }: any) => {
        frameRunCount += 1;
        // Wrap input dispose to verify inputTensor itself is disposed inside finally
        const origDispose = input?.dispose?.bind(input);
        if (input && typeof origDispose === 'function') {
          input.dispose = () => {
            disposedIds.push(`input-${frameRunCount}`);
            origDispose();
          };
        }
        if (useSlowRun) {
          slowRunStarted = true;
          await new Promise<void>((resolve) => {
            resolveSlowRun = resolve;
          });
        }
        const n = frameRunCount;
        return {
          output: makeTensor(`output-${n}`, 0.1),
          stateN: makeTensor(`state-${n}`),
        };
      },
    };

    try {
      await (engine as any).processFrame(new Float32Array(512));
      await (engine as any).processFrame(new Float32Array(512));

      // First frame should dispose state-0, input-1, output-1; second frame should dispose state-1, input-2, output-2
      expect(disposedIds).toContain('state-0');
      expect(disposedIds).toContain('output-1');
      expect(disposedIds).toContain('state-1');
      expect(disposedIds).toContain('output-2');

      // Single-flight busy-drop guard inside enqueueSamples
      useSlowRun = true;
      (engine as any).enqueueSamples(new Float32Array(512));
      expect(engine.getDebugStats().inferenceInFlight).toBe(true);
      (engine as any).enqueueSamples(new Float32Array(512));
      (engine as any).enqueueSamples(new Float32Array(512));
      expect(engine.getDebugStats().droppedBusyFrames).toBe(2);

      // Finish slow frame & stop clean
      while (!slowRunStarted) {
        await new Promise((r) => setTimeout(r, 2));
      }
      resolveSlowRun();
      await (engine as any).activeRunPromise;
      expect(engine.getDebugStats().inferenceInFlight).toBe(false);
    } finally {
      (engine as any).running = false;
      (engine as any).session = null;
      (engine as any).disposeVadTensors();
    }

    // 2. Vosk Standby Wake Gate trips circuit breaker on 3 failures in 5m and forcibly terminates worker
    resetWakeGateCircuitBreaker();
    let workerTerminated = 0;
    let modelTerminated = 0;
    const listeners = new Map<string, Array<(ev?: any) => void>>();

    class HangingRecognizer extends EventTarget {
      setWords(_v: boolean) {}
      acceptWaveformFloat(_pcm: Float32Array, _sr: number) {}
      retrieveFinalResult() {}
      remove() {}
    }

    const fakeModel = {
      KaldiRecognizer: HangingRecognizer,
      worker: {
        terminate: () => {
          workerTerminated += 1;
        },
      },
      terminate: () => {
        modelTerminated += 1;
      },
      on: (event: string, cb: (ev?: any) => void) => {
        const arr = listeners.get(event) || [];
        arr.push(cb);
        listeners.set(event, arr);
      },
    } as any;

    setStandbyWakeModelLoaderForTest(async () => fakeModel);
    const pcm = new Float32Array(8000);
    const grammarJson = buildStandbyWakeGrammar('timer');
    let fakeNow = 1_750_000_000_000;

    try {
      // Failure 1 (first timeout -> soft timedOut)
      const f1 = await transcribeStandbyWakeGateWithVosk(
        'http://127.0.0.1/mock.tar.gz',
        pcm,
        grammarJson,
        25,
        () => fakeNow,
      );
      expect(f1.timedOut).toBe(true);
      expect(isWakeGateCircuitTripped()).toBe(false);

      // Failure 2 (second timeout -> rejects timed out twice, not yet 3rd strike)
      fakeNow += 1000;
      let err2 = '';
      try {
        await transcribeStandbyWakeGateWithVosk(
          'http://127.0.0.1/mock.tar.gz',
          pcm,
          grammarJson,
          25,
          () => fakeNow,
        );
      } catch (err) {
        err2 = err instanceof Error ? err.message : String(err);
      }
      expect(err2).toMatch(/timed out twice/i);
      expect(isWakeGateCircuitTripped()).toBe(false);

      // Failure 3 within 5 minutes -> trips circuit breaker & terminates WASM worker
      fakeNow += 1000;
      let err3 = '';
      try {
        await transcribeStandbyWakeGateWithVosk(
          'http://127.0.0.1/mock.tar.gz',
          pcm,
          grammarJson,
          25,
          () => fakeNow,
        );
      } catch (err) {
        err3 = err instanceof Error ? err.message : String(err);
      }
      expect(err3).toMatch(/circuit breaker tripped/i);
      expect(isWakeGateCircuitTripped()).toBe(true);
      expect(modelTerminated).toBeGreaterThanOrEqual(1);
      expect(workerTerminated).toBeGreaterThanOrEqual(1);

      // While tripped, calls fail immediately without spawning worker/recognizer
      let errOpen = '';
      try {
        await transcribeStandbyWakeGateWithVosk(
          'http://127.0.0.1/mock.tar.gz',
          pcm,
          grammarJson,
          25,
          () => fakeNow,
        );
      } catch (err) {
        errOpen = err instanceof Error ? err.message : String(err);
      }
      expect(errOpen).toMatch(/circuit breaker is open/i);
      expect(getStandbyWakeRecognizerDebugInfo(fakeNow).circuitTripped).toBe(true);
    } finally {
      resetWakeGateCircuitBreaker();
      releaseStandbyWakeRecognizer();
      setStandbyWakeModelLoaderForTest(null);
    }
  });

  test('v3.8.2: ensureAudioPipelineAlive flags closed AudioContext, resumes interrupted state, and ElectronHybridVoiceController.ensureAudioAlive coalesces concurrent recovery calls', async () => {
    // 1. Closed AudioContext must trigger needsRestart=true so dead audio pipelines recover cleanly
    const closedRes = await ensureAudioPipelineAlive({
      audioCtx: { state: 'closed' as AudioContextState },
      mediaStream: {
        getAudioTracks: () => [{ readyState: 'live', muted: false }],
      },
    });
    expect(closedRes.needsRestart).toBe(true);
    expect(closedRes.resumedAudio).toBe(false);

    // 2. Interrupted AudioContext attempts resume() safely
    let resumeAttempts = 0;
    const interruptedCtx = {
      state: 'interrupted' as unknown as AudioContextState,
      resume: async () => {
        resumeAttempts += 1;
        (interruptedCtx as any).state = 'running';
      },
    };
    const interruptedRes = await ensureAudioPipelineAlive({
      audioCtx: interruptedCtx,
      mediaStream: {
        getAudioTracks: () => [{ readyState: 'live', muted: false }],
      },
    });
    expect(resumeAttempts).toBe(1);
    expect(interruptedRes.resumedAudio).toBe(true);
    expect(interruptedRes.needsRestart).toBe(false);

    // 3. Concurrent ensureAudioAlive() calls during rapid Mini/Blur transitions coalesce to 1 flight
    const ctrl = new ElectronHybridVoiceController();
    let vadEnsureCalls = 0;
    let startCalls = 0;
    let resolveVad!: (val: { resumedAudio: boolean; needsRestart: boolean }) => void;

    (ctrl as any).active = true;
    (ctrl as any).activeStartArgs = {
      context: { wakeWord: 'timer', voiceEngineMode: 'auto' },
      onEvent: () => {},
    };
    (ctrl as any).vad = {
      isPlaybackMuted: () => false,
      setPlaybackMuted: () => {},
      ensureAudioAlive: () => {
        vadEnsureCalls += 1;
        return new Promise<{ resumedAudio: boolean; needsRestart: boolean }>(
          (resolve) => {
            resolveVad = resolve;
          },
        );
      },
    };
    (ctrl as any).start = async () => {
      startCalls += 1;
      return { ok: true };
    };

    const p1 = ctrl.ensureAudioAlive(100_000);
    const p2 = ctrl.ensureAudioAlive(100_050);
    const p3 = ctrl.ensureAudioAlive(100_100);
    expect(vadEnsureCalls).toBe(1);

    resolveVad({ resumedAudio: true, needsRestart: true });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(startCalls).toBe(1);
    expect(r1).toEqual({ resumedAudio: true, restarted: true });
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
  });

  test('v3.8.2: ElectronHybridVoiceController.start() aborts cleanly when stop() runs while prior teardown is awaiting', async () => {
    const ctrl = new ElectronHybridVoiceController();
    const stopResolvers: Array<() => void> = [];
    let vadStartCalls = 0;
    let prepareCalls = 0;

    (ctrl as any).vad = {
      stop: () =>
        new Promise<void>((resolve) => {
          stopResolvers.push(resolve);
        }),
      start: async () => {
        vadStartCalls += 1;
      },
    };

    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      electronAPI: {
        voicePrepareHybridRuntime: async () => {
          prepareCalls += 1;
          return {
            ok: true,
            sileroUrl: 'http://127.0.0.1/silero.onnx',
            ortBaseUrl: 'http://127.0.0.1/ort/',
            statuses: {
              silero: { ready: true },
              whisper: { ready: true },
              vosk: { ready: false },
            },
          };
        },
        voiceGetGeminiConfig: async () => ({ configured: false, model: 'gemini-3.5-flash-lite' }),
      },
    };

    try {
      const startPromise = ctrl.start(
        {
          wakeWord: 'timer',
          voiceEngineMode: 'auto',
          tags: [],
          getCommandContext: () => ({
            wakeStage: 'standby',
            activeTimer: {
              status: 'idle',
              lectureName: '',
              subject: 'General',
              netMinutes: 0,
            },
            tags: [],
            canUndoDiscard: false,
          }),
        },
        () => {},
      );

      // While start() is still awaiting stopInternal(), external stop() arrives
      const stopPromise = ctrl.stop();
      stopResolvers.forEach((r) => r());
      await Promise.all([startPromise, stopPromise]);

      expect(prepareCalls).toBe(0);
      expect(vadStartCalls).toBe(0);
      expect((ctrl as any).active).toBe(false);
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });

  test('v3.8.3: Standby false-wake elimination rejects distractors, low confidence, sub-120ms glitches, and noise floor while passing genuine Timer', () => {
    expect(STANDBY_WAKE_DISTRACTOR_TOKENS.length).toBeGreaterThanOrEqual(25);
    expect(STANDBY_WAKE_MIN_WORD_CONF).toBe(0.5);

    const bareWakePcm = new Float32Array(16000);
    for (let i = 1400; i < 7400; i++) {
      bareWakePcm[i] = Math.sin(i * 0.1) * 0.15;
    }
    const speechPcm = new Float32Array(16000);
    for (let i = 1400; i < speechPcm.length; i++) {
      speechPcm[i] = Math.sin(i * 0.1) * 0.15;
    }
    const noiseFloorPcm = new Float32Array(16000);
    for (let i = 0; i < noiseFloorPcm.length; i++) {
      noiseFloorPcm[i] = Math.sin(i * 0.1) * 0.002;
    }

    // Distractor words must ignore cleanly with 0 AI calls
    for (const bad of ['time', 'dinner', 'water', 'try [unk]']) {
      expect(
        classifyStandbyWakeUtterance({
          rawText: bad,
          words: [{ word: bad.split(' ')[0], start: 0.1, end: 0.45, conf: 0.92 }],
          pcm16k: speechPcm,
          speechDurationMs: 400,
          speechRmsDb: -25,
          wakeWord: 'timer',
        }),
      ).toEqual({ action: 'ignore' });
    }

    // Low word confidence hallucination (< 0.68) must be rejected
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.45, conf: 0.42 }],
        pcm16k: bareWakePcm,
        speechDurationMs: 400,
        speechRmsDb: -25,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'ignore' });

    // Ultra-short word glitch (< 0.16s) or sub-180ms clip must be rejected
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.18, conf: 0.9 }],
        pcm16k: bareWakePcm,
        speechDurationMs: 300,
        speechRmsDb: -24,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'ignore' });
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.05, end: 0.25, conf: 0.92 }],
        pcm16k: bareWakePcm,
        speechDurationMs: 120,
        speechRmsDb: -24,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'ignore' });

    // Acoustic noise-floor hiss must be rejected
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.45, conf: 0.9 }],
        pcm16k: noiseFloorPcm,
        speechDurationMs: 380,
        speechRmsDb: -54,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'ignore' });

    // Genuine spoken "timer" passes immediately
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.45, conf: 0.88 }],
        pcm16k: bareWakePcm,
        speechDurationMs: 380,
        speechRmsDb: -25,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_only', wakeTranscript: 'timer' });

    // Genuine one-shot "timer [unk]" passes and forwards immediately
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer [unk]',
        words: [
          { word: 'timer', start: 0.1, end: 0.45, conf: 0.86 },
          { word: '[unk]', start: 0.55, end: 1.0, conf: 0.7 },
        ],
        pcm16k: speechPcm,
        speechDurationMs: 900,
        speechRmsDb: -24,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_and_forward', wakeTranscript: 'timer' });
  });

  test('v3.8.3: Mic Sensitivity presets (Normal/High/Max) apply live gain + VAD thresholds and persist across hydrate', async () => {
    expect(getSileroSensitivityProfile('normal')).toEqual({
      sensitivity: 'normal',
      gain: 1.0,
      onsetProb: 0.34,
      releaseProb: 0.22,
      standbyMinRmsDb: -50,
      awakeMinRmsDb: -52,
    });
    expect(getSileroSensitivityProfile('high')).toEqual({
      sensitivity: 'high',
      gain: 1.6,
      onsetProb: 0.28,
      releaseProb: 0.18,
      standbyMinRmsDb: -54,
      awakeMinRmsDb: -56,
    });
    expect(getSileroSensitivityProfile('max')).toEqual({
      sensitivity: 'max',
      gain: 2.4,
      onsetProb: 0.22,
      releaseProb: 0.14,
      standbyMinRmsDb: -58,
      awakeMinRmsDb: -60,
    });

    // Soft -56 dB speech is rejected at Normal, accepted at Max
    expect(
      shouldDiscardSpeechSegment('standby', { speechDurationMs: 400, speechRmsDb: -56 }, 'normal'),
    ).toBe(true);
    expect(
      shouldDiscardSpeechSegment('standby', { speechDurationMs: 400, speechRmsDb: -56 }, 'max'),
    ).toBe(false);

    // Live SileroVadEngine.setMicSensitivity updates GainNode + profile immediately without restart
    const vad = new SileroVadEngine();
    const setTargetCalls: number[] = [];
    (vad as any).audioCtx = { currentTime: 12 };
    (vad as any).micGainNode = {
      gain: {
        setTargetAtTime: (val: number) => {
          setTargetCalls.push(val);
        },
      },
    };
    vad.setMicSensitivity('max');
    expect(setTargetCalls).toEqual([2.4]);
    expect(vad.getMicSensitivityProfile().onsetProb).toBe(0.22);

    // Store persistence across hydrate()
    resetIsolatedTestStoreState();
    await useStudyStore.getState().setSetting('voice_mic_sensitivity', 'max');
    useStudyStore.setState({ settings: {}, isHydrated: false });
    await useStudyStore.getState().hydrate();
    expect(useStudyStore.getState().settings.voice_mic_sensitivity).toBe('max');
  });

  test('v3.8.5 fixes: Online-only bypasses Vosk completely, hot-reloads key/mode changes live, and recovers gracefully from Gemini errors', async () => {
    resetIsolatedTestStoreState();
    const ctrl = new ElectronHybridVoiceController();
    (ctrl as any).sm.updateConfig({
      mode: 'online',
      geminiConfigured: true,
      sileroReady: true,
      voskReady: true,
      isOnline: true,
    });

    let voskCalls = 0;
    let geminiCalls = 0;
    const notifications: Array<{ msg: string; level: string }> = [];
    const emitted: any[] = [];
    const prevWin = (globalThis as any).window;
    let nextGeminiResp: any = {
      ok: true,
      rawText: JSON.stringify({
        transcript: 'timer start OS lecture 1',
        actions: [
          { intent: 'wake' },
          { intent: 'start', title: 'OS Lecture 1', tag: 'OS' },
        ],
      }),
      latencyMs: 95,
    };
    let statusGeminiConfigured = true;
    let statusGeminiModel = 'gemini-3.5-flash-lite';

    ctrl.setNotificationCallback((msg, level) => {
      notifications.push({ msg, level });
    });

    try {
      (globalThis as any).window = {
        electronAPI: {
          voiceGeminiInterpret: async () => {
            geminiCalls += 1;
            return nextGeminiResp;
          },
          voiceGetGeminiStatus: async () => ({
            configured: statusGeminiConfigured,
            model: statusGeminiModel,
          }),
        },
      };

      const startCtx = {
        wakeWord: 'timer',
        localWakeGateEnabled: true,
        micSensitivity: 'normal' as const,
        tags: [{ code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' }],
        transcribeWakeGateFn: async () => {
          voskCalls += 1;
          return { rawText: 'timer', text: 'timer', words: [] };
        },
        getCommandContext: () => ({
          wakeStage: ctrl.getSnapshot().wakeStage,
          activeTimer: {
            status: 'idle' as const,
            lectureName: '',
            subject: 'General',
            netMinutes: 0,
          },
          tags: [{ code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' }],
          canUndoDiscard: false,
        }),
      };

      // 1. Online-only Standby speech bypasses Vosk 100%, emits Understanding..., and transitions to Awake + Command
      ctrl.setStage('standby');
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(16000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 1000,
          speechDurationMs: 700,
          speechRmsDb: -22,
        },
        startCtx,
        (ev) => emitted.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(voskCalls).toBe(0);
      expect(geminiCalls).toBe(1);
      expect(emitted.some((e) => e.type === 'partial' && e.text === 'Understanding...')).toBe(true);
      expect(
        emitted.some(
          (e) =>
            e.type === 'command' &&
            e.commands?.some((c: any) => c.type === 'start' && c.lectureName === 'OS Lecture 1'),
        ),
      ).toBe(true);
      expect(ctrl.getSnapshot().lastVoiceDiagnostic).toContain('Gemini');
      expect(ctrl.getSnapshot().localWakeGateState).toBe('off');

      // 2. Online-only Gemini AUTH error notifies clearly and clears Listening... WITHOUT emitting terminal error
      emitted.length = 0;
      notifications.length = 0;
      ctrl.setStage('standby');
      nextGeminiResp = {
        ok: false,
        errorCode: 'AUTH',
        error: 'API key not valid',
        latencyMs: 50,
      };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(16000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 900,
          speechDurationMs: 600,
          speechRmsDb: -24,
        },
        startCtx,
        (ev) => emitted.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(voskCalls).toBe(0);
      expect(geminiCalls).toBe(2);
      expect(notifications.length).toBe(1);
      expect(notifications[0].level).toBe('warning');
      expect(emitted.some((e) => e.type === 'error')).toBe(false);
      expect(emitted[emitted.length - 1]).toEqual({ type: 'partial', text: '' });

      // 3. Auto mode Vosk timedOut falls back to Gemini cleanly rather than dropping Listening...
      ctrl.setEngineMode('auto');
      ctrl.setStage('standby');
      emitted.length = 0;
      nextGeminiResp = {
        ok: true,
        rawText: JSON.stringify({
          transcript: 'timer',
          actions: [{ intent: 'wake' }],
        }),
        latencyMs: 80,
      };
      const timedOutCtx = {
        ...startCtx,
        transcribeWakeGateFn: async () => ({
          rawText: '',
          text: '',
          words: [],
          timedOut: true,
        }),
      };
      await ctrl.handleSpeechSegment(
        {
          pcm16k: new Float32Array(16000),
          wavBytes: new Uint8Array([1, 2, 3]),
          wavBase64: 'T1JJR19XQVZfUExBWQ==',
          durationMs: 700,
          speechDurationMs: 420,
          speechRmsDb: -23,
        },
        timedOutCtx,
        (ev) => emitted.push(ev),
        0,
        { localWakeModelUrl: 'http://127.0.0.1:47831/vosk.zip', bypassActiveCheck: true },
      );
      expect(geminiCalls).toBe(3);
      expect(emitted.some((e) => e.type === 'command' && e.command?.type === 'wake')).toBe(true);

      // 4. notifyGeminiKeysChanged() resets 2-strike failover back to online-gemini without restart
      (ctrl as any).sm.onGeminiFailure('NETWORK', 'Drop 1');
      (ctrl as any).sm.onGeminiFailure('NETWORK', 'Drop 2');
      expect(ctrl.getSnapshot().inFailover).toBe(true);
      expect(ctrl.getSnapshot().activeBackend).not.toBe('online-gemini');
      statusGeminiConfigured = true;
      const reloaded = await ctrl.notifyGeminiKeysChanged();
      expect(reloaded.inFailover).toBe(false);
      expect(reloaded.activeBackend).toBe('online-gemini');

      // 5. Store setSetting live-updates hybridVoiceState for engine mode & wake gate without restart
      await useStudyStore.getState().setSetting('voice_engine_mode', 'online');
      expect(useStudyStore.getState().hybridVoiceState.mode).toBe('online');
      await useStudyStore.getState().setSetting('voice_local_wake_gate', 'false');
      expect(useStudyStore.getState().hybridVoiceState.localWakeGateState).toBe('off');
      await useStudyStore.getState().setSetting('voice_engine_mode', 'auto');
      await useStudyStore.getState().setSetting('voice_local_wake_gate', 'true');
      expect(useStudyStore.getState().hybridVoiceState.mode).toBe('auto');
    } finally {
      getHybridVoiceController().setEngineMode('auto');
      getHybridVoiceController().setLocalWakeGateEnabled(true);
      resetIsolatedTestStoreState();
      await ctrl.stop();
      if (prevWin === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWin;
      }
    }
  });

  test('v3.8.5 fixes: Silero active-speech RMS excludes pre-roll silence, fires onSegmentDropped, and normalizes cumulative Vosk clipTimeOffsetSec', async () => {
    // 1. SileroVadEngine active-speech RMS ignores pre-roll silence & emits captured / dropped segments accurately
    const captured: any[] = [];
    const dropped: any[] = [];
    const vad = new SileroVadEngine();
    vad.setStage('standby');
    (vad as any).running = true;
    (vad as any).callbacks = {
      onSpeechSegment: (seg: any) => captured.push(seg),
      onSegmentDropped: (info: any) => dropped.push(info),
    };

    let probs: number[] = [];
    let probIdx = 0;
    (vad as any).session = {
      run: async () => {
        const p = probs[probIdx] ?? 0.05;
        probIdx += 1;
        return {
          output: { data: new Float32Array([p]) },
          stateN: { dispose: () => {} },
        };
      },
    };
    (vad as any).vadState = { dispose: () => {} };
    (vad as any).srTensor = { dispose: () => {} };

    const silentFrame = new Float32Array(512).fill(1e-5);
    const quietSpeechFrame = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      quietSpeechFrame[i] = Math.sin(i * 0.15) * 0.0055; // ~-48.2 dB: passes Normal (-50 dB), would have failed if diluted by 10 silent pre-roll frames!
    }
    const ultraQuietFrame = new Float32Array(512).fill(0.0005); // ~-66 dB

    // Run A: 10 silent pre-roll frames + 6 quiet speech frames (192ms) + 20 silent tail frames
    probs = [
      ...new Array(10).fill(0.05),
      ...new Array(6).fill(0.92),
      ...new Array(20).fill(0.05),
    ];
    probIdx = 0;
    for (let i = 0; i < 10; i++) await (vad as any).processFrame(silentFrame);
    for (let i = 0; i < 6; i++) await (vad as any).processFrame(quietSpeechFrame);
    for (let i = 0; i < 20; i++) await (vad as any).processFrame(silentFrame);
    expect(captured.length).toBe(1);
    expect(captured[0].speechDurationMs).toBe(192);
    expect(captured[0].speechRmsDb).toBeGreaterThan(-50);
    expect(dropped.length).toBe(0);

    // Run B: ultra-quiet segment (-66 dB) fires onSegmentDropped('too-quiet')
    probs = [...new Array(6).fill(0.92), ...new Array(20).fill(0.05)];
    probIdx = 0;
    for (let i = 0; i < 6; i++) await (vad as any).processFrame(ultraQuietFrame);
    for (let i = 0; i < 20; i++) await (vad as any).processFrame(silentFrame);
    expect(captured.length).toBe(1);
    expect(dropped.length).toBe(1);
    expect(dropped[0].reason).toBe('too-quiet');

    // 2. Sensitivity-adaptive standby Vosk floor (-51 / -54 / -58) + cumulative clipTimeOffsetSec normalization
    expect(resolveStandbyWakeMinSpeechRmsDb('normal')).toBe(-51);
    expect(resolveStandbyWakeMinSpeechRmsDb('high')).toBe(-54);
    expect(resolveStandbyWakeMinSpeechRmsDb('max')).toBe(-58);

    // Build 1.5s clip: "timer" ends at 0.55s in clip, trailing command "start" sits at 0.70s..1.25s.
    // Cumulative Vosk recognizer offset is 12.0s -> Vosk reports word end at 12.55s!
    const offsetPcm = new Float32Array(24000);
    for (let i = 1600; i < 8800; i++) offsetPcm[i] = Math.sin(i * 0.1) * 0.14;
    for (let i = 11200; i < 20000; i++) offsetPcm[i] = Math.sin(i * 0.12) * 0.14;

    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 12.1, end: 12.55, conf: 0.96 }],
        clipTimeOffsetSec: 12.0,
        pcm16k: offsetPcm,
        speechDurationMs: 1100,
        speechRmsDb: -22,
        micSensitivity: 'normal',
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_and_forward', wakeTranscript: 'timer' });

    // Soft -49.6 dB "timer" passes normal (-51 dB) floor cleanly
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.5, conf: 0.94 }],
        speechDurationMs: 416,
        speechRmsDb: -49.62,
        micSensitivity: 'normal',
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_only', wakeTranscript: 'timer' });
  });

  test('v3.8.7 fixes: Offline command grammar, PCM16k scaling/padding, dual-result draining, laptop-mic wake calibration, and Offline-only Understanding -> Heard flow', async () => {
    // 1. Dedicated Lapwork Offline Command Grammar contains required phrases & excludes single-letter noise
    const grammar = JSON.parse(
      buildOfflineCommandGrammar('Timer', [
        { code: 'OS', label: 'Operating Systems', colorToken: 'subject-os' },
      ]),
    ) as string[];
    expect(grammar[grammar.length - 1]).toBe('[unk]');
    for (const required of [
      'timer',
      'undo',
      'start',
      'start timer',
      'timer start',
      'resume',
      'continue',
      'pause',
      'pause timer',
      'timer pause',
      'stop',
      'hold',
      'save',
      'finish',
      'complete',
      'end',
      'discard',
      'reset',
      'cancel',
      'discard and quit',
      'quit',
      'close',
      'open',
      'show',
      'expand',
      'full',
      'minimize',
      'mini',
      'hide',
      'sleep',
      'standby',
      'break',
      'take a break',
      'micro break',
      'shuru',
      'shuru karo',
      'roko',
      'band karo',
      'operating systems',
      'start operating systems',
    ]) {
      expect(grammar).toContain(required);
    }
    for (const noise of ['a', 'b', 'c', 'd', 'e', 'f']) {
      expect(grammar).not.toContain(noise);
    }

    // 2. Parser maps offline synonyms cleanly (complete, shuru karo, roko, expand, full, mini, reset, cancel, start timer)
    expect(parseVoiceTranscript('start timer', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'start',
      lectureName: '',
    });
    expect(parseVoiceTranscript('shuru karo', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'start',
      lectureName: '',
    });
    expect(parseVoiceTranscript('roko', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'pause',
    });
    expect(parseVoiceTranscript('complete', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'save',
    });
    expect(parseVoiceTranscript('reset', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'discard',
    });
    expect(parseVoiceTranscript('cancel', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'discard',
    });
    expect(parseVoiceTranscript('expand', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'open_window',
    });
    expect(parseVoiceTranscript('full', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'open_window',
    });
    expect(parseVoiceTranscript('mini', 'timer', [], { allowWithoutWakeWord: true })).toEqual({
      type: 'app_action',
      action: 'open_mini_window',
    });
    expect(parseVoiceTranscript('Timer save and reset')).toEqual({ type: 'save' });

    // 3. preparePcm16kForVosk keeps Float32 in [-1, 1] (no 32768 double-scaling), boosts soft mic input, and appends 250ms silence pad
    const quietClip = new Float32Array(8000);
    for (let i = 0; i < 8000; i++) quietClip[i] = Math.sin(i * 0.1) * 0.05;
    const prepped = preparePcm16kForVosk(quietClip);
    expect(prepped.length).toBe(8000 + 4000);
    let maxVal = 0;
    for (let i = 0; i < 8000; i++) {
      maxVal = Math.max(maxVal, Math.abs(prepped[i]));
    }
    expect(maxVal).toBeGreaterThan(0.18);
    expect(maxVal <= 1.0).toBe(true);
    expect(prepped[11999]).toBe(0);

    // 4. Standby wake accepts calibrated laptop-mic confidence (0.55) and duration (0.13s)
    const wakePcm = new Float32Array(16000);
    for (let i = 1000; i < 7000; i++) wakePcm[i] = Math.sin(i * 0.1) * 0.12;
    expect(
      classifyStandbyWakeUtterance({
        rawText: 'timer',
        words: [{ word: 'timer', start: 0.1, end: 0.23, conf: 0.55 }],
        pcm16k: wakePcm,
        speechDurationMs: 320,
        speechRmsDb: -28,
        wakeWord: 'timer',
      }),
    ).toEqual({ action: 'wake_only', wakeTranscript: 'timer' });

    // 5. KaldiRecognizer dual-result draining: internal endpoint 'result' + trailing retrieveFinalResult() 'result' are BOTH captured
    let offlineCreated = 0;
    class DualEndpointMockRecognizer extends EventTarget {
      setWords(_v: boolean) {}
      acceptWaveformFloat(_pcm: Float32Array, _sr: number) {
        queueMicrotask(() => {
          // Simulate internal endpoint firing on leading breath before actual command arrives in FinalResult
          this.dispatchEvent(
            new CustomEvent('result', {
              detail: { result: { text: 'timer' } },
            }),
          );
        });
      }
      retrieveFinalResult() {
        setTimeout(() => {
          this.dispatchEvent(
            new CustomEvent('result', {
              detail: { result: { text: 'start' } },
            }),
          );
        }, 5);
      }
      remove() {}
    }

    const dualModel = {
      KaldiRecognizer: function () {
        offlineCreated += 1;
        return new DualEndpointMockRecognizer();
      } as any,
    } as any;

    setStandbyWakeModelLoaderForTest(async () => dualModel);
    try {
      const cmdGrammar = buildOfflineCommandGrammar('timer');
      const t1 = await transcribePcm16kWithVosk('http://127.0.0.1/mock.tar.gz', quietClip, cmdGrammar);
      const t2 = await transcribePcm16kWithVosk('http://127.0.0.1/mock.tar.gz', quietClip, cmdGrammar);
      expect(t1).toBe('timer start');
      expect(t2).toBe('timer start');
      expect(offlineCreated).toBe(1); // Persistent offline recognizer reused cleanly
    } finally {
      releaseOfflineCommandRecognizer();
      releaseCachedVoskModel();
      setStandbyWakeModelLoaderForTest(null);
    }

    // 6. Offline-only ElectronHybridVoiceController emits Understanding... -> transcript -> Last heard diagnostic
    const ctrl = new ElectronHybridVoiceController();
    (ctrl as any).sm.updateConfig({
      mode: 'offline',
      geminiConfigured: false,
      sileroReady: true,
      whisperReady: false,
      voskReady: true,
      isOnline: false,
    });
    const emitted: any[] = [];
    const offlineCtx = {
      wakeWord: 'timer',
      tags: [],
      transcribeOfflineVoskFn: async (_url: string, _pcm: Float32Array, g?: string) => {
        expect(g).toBeDefined();
        const list = JSON.parse(g!) as string[];
        expect(list).toContain('timer start');
        return 'timer start';
      },
      getCommandContext: () => ({
        wakeStage: 'standby' as const,
        activeTimer: {
          status: 'idle' as const,
          lectureName: '',
          subject: 'General',
          netMinutes: 0,
        },
        tags: [],
        canUndoDiscard: false,
      }),
    };

    await ctrl.handleSpeechSegment(
      {
        pcm16k: quietClip,
        wavBytes: new Uint8Array([1, 2, 3]),
        wavBase64: 'T1JJRw==',
        durationMs: 500,
        speechDurationMs: 420,
        speechRmsDb: -24,
      },
      offlineCtx,
      (ev) => emitted.push(ev),
      0,
      { localOfflineVoskUrl: 'http://127.0.0.1/mock.tar.gz', bypassActiveCheck: true },
    );
    expect(emitted.some((e) => e.type === 'partial' && e.text === 'Understanding...')).toBe(true);
    expect(emitted.some((e) => e.type === 'transcript' && e.text === 'timer start')).toBe(true);
    expect(ctrl.getSnapshot().lastVoiceDiagnostic).toBe('Last heard: "timer start" (offline-vosk)');

    // Error propagation in Offline-only surfaces exact diagnostic instead of swallowing silently
    emitted.length = 0;
    await ctrl.handleSpeechSegment(
      {
        pcm16k: quietClip,
        wavBytes: new Uint8Array([1, 2, 3]),
        wavBase64: 'T1JJRw==',
        durationMs: 500,
        speechDurationMs: 420,
        speechRmsDb: -24,
      },
      {
        ...offlineCtx,
        transcribeOfflineVoskFn: async () => {
          throw new Error('Vosk worker failed to load speech model.');
        },
      },
      (ev) => emitted.push(ev),
      0,
      { localOfflineVoskUrl: 'http://127.0.0.1/mock.tar.gz', bypassActiveCheck: true },
    );
    expect(ctrl.getSnapshot().lastVoiceDiagnostic).toContain('Vosk worker failed to load speech model.');
    expect(emitted[emitted.length - 1]).toEqual({ type: 'partial', text: '' });
  });
});
