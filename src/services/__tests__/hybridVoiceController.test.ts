import { describe, expect, test } from 'bun:test';
import { setPlatformAdapter } from '../../platform';
import { webFallbackAdapter } from '../../platform/webFallbackAdapter';
import { parseGeminiVoiceResponse } from '../geminiVoiceClient';
import { HybridVoiceStateMachine } from '../hybridVoiceController';
import { encodePcm16Wav, normalizeSpeechClip } from '../sileroVadEngine';
import { executeVoiceCommand } from '../voiceService';
import { useStudyStore } from '../../store/useStudyStore';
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

    // Fail over cleanly to offline-whisper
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

    sm.onGeminiFailure('TIMEOUT', 'Timed out');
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
  test('normalizeSpeechClip removes DC offset and boosts quiet signals without clipping', () => {
    expect(normalizeSpeechClip(new Float32Array(0)).length).toBe(0);

    // Quiet signal (+0.02 DC offset, +/-0.05 amplitude)
    const quiet = new Float32Array([0.07, -0.03, 0.07, -0.03]);
    const normalized = normalizeSpeechClip(quiet);
    let maxAbs = 0;
    let sum = 0;
    for (let i = 0; i < normalized.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(normalized[i]));
      sum += normalized[i];
    }
    expect(Math.abs(sum)).toBeLessThan(1e-5);
    expect(Math.abs(maxAbs - 0.6)).toBeLessThan(0.01);
    expect(maxAbs <= 1).toBe(true);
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

  test('discardWithUndo and undoLastDiscard restore running timer state inside 6s window and expire after', async () => {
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

    // Discard again and verify expiry after > 6s
    await useStudyStore.getState().discardWithUndo(t0 + 60_000);
    const expiredUndo = await useStudyStore
      .getState()
      .undoLastDiscard(t0 + 70_000);
    expect(expiredUndo).toBe(false);
    expect(useStudyStore.getState().activeTimer.status).toBe('idle');
  });
});
