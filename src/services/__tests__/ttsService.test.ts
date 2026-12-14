import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'events';
import type { OUTPUT_FORMAT } from 'msedge-tts';
import {
  clearNeuralTtsCache,
  formatProsodyRate,
  getNeuralTtsCacheSize,
  NEURAL_TTS_TIMEOUT_MS,
  resolveEffectiveNeuralVoice,
  sanitizeNeuralVoice,
  synthesizeNeuralTts,
  type NeuralTtsClientLike,
} from '../../../electron/neuralTtsService';
import {
  detectSpokenReplyLanguage,
  formatVoiceReply,
  registerPlaybackMuteHandler,
  resetTtsSuppression,
  resolveTtsConfigFromSettings,
  setTtsConfig,
  speakFeedback,
} from '../ttsService';

function createMockNeuralClient(options?: {
  chunks?: Buffer[];
  hangForever?: boolean;
  onInvoke?: (args: {
    voice: string;
    format: OUTPUT_FORMAT;
    text: string;
    rate?: string;
  }) => void;
  onClose?: () => void;
}): NeuralTtsClientLike {
  let capturedVoice = '';
  let capturedFormat = '' as OUTPUT_FORMAT;

  return {
    async setMetadata(voice, format) {
      capturedVoice = voice;
      capturedFormat = format;
      if (options?.hangForever) {
        await new Promise<void>(() => {});
      }
    },
    toStream(text, streamOpts) {
      options?.onInvoke?.({
        voice: capturedVoice,
        format: capturedFormat,
        text,
        rate: streamOpts?.rate,
      });
      const emitter = new EventEmitter();
      queueMicrotask(() => {
        for (const chunk of options?.chunks ?? [Buffer.from('mp3-bytes')]) {
          emitter.emit('data', chunk);
        }
        emitter.emit('end');
      });
      return {
        audioStream: emitter as unknown as NodeJS.ReadableStream,
      };
    },
    close() {
      options?.onClose?.();
    },
  };
}

describe('neuralTtsService & ttsService (Step 20)', () => {
  const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origAudioDesc = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origUtteranceDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    'SpeechSynthesisUtterance',
  );
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    clearNeuralTtsCache();
    resetTtsSuppression();
    registerPlaybackMuteHandler(null);
    setTtsConfig({
      engine: 'neural',
      voice: 'hi-IN-SwaraNeural',
      rate: 1.05,
      replyLanguage: 'auto',
    });
  });

  afterEach(() => {
    clearNeuralTtsCache();
    resetTtsSuppression();
    registerPlaybackMuteHandler(null);
    setTtsConfig({
      engine: 'neural',
      voice: 'hi-IN-SwaraNeural',
      rate: 1.05,
      replyLanguage: 'auto',
    });

    if (origWindowDesc) {
      Object.defineProperty(globalThis, 'window', origWindowDesc);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }

    if (origAudioDesc) {
      Object.defineProperty(globalThis, 'Audio', origAudioDesc);
    } else {
      delete (globalThis as Record<string, unknown>).Audio;
    }

    if (origNavDesc) {
      Object.defineProperty(globalThis, 'navigator', origNavDesc);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }

    if (origUtteranceDesc) {
      Object.defineProperty(
        globalThis,
        'SpeechSynthesisUtterance',
        origUtteranceDesc,
      );
    } else {
      delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    }

    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  test('synthesizes MP3 audio with XML escaping, prosody rate, and 60-entry LRU cache hit', async () => {
    const calls: Array<{
      voice: string;
      text: string;
      rate?: string;
    }> = [];

    const first = await synthesizeNeuralTts(
      {
        text: 'Lec <1> & "hi" \'ok\'',
        voice: 'hi-IN-SwaraNeural',
        rate: 1.15,
      },
      {
        createClient: () =>
          createMockNeuralClient({
            chunks: [Buffer.from('partA'), Buffer.from('partB')],
            onInvoke: ({ voice, text, rate }) =>
              calls.push({ voice, text, rate }),
          }),
      },
    );

    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.cached).toBe(false);
      expect(first.mimeType).toBe('audio/mpeg');
      expect(Buffer.from(first.audioBase64, 'base64').toString('utf8')).toBe(
        'partApartB',
      );
    }
    expect(calls).toEqual([
      {
        voice: 'hi-IN-SwaraNeural',
        text: 'Lec &lt;1&gt; &amp; &quot;hi&quot; &apos;ok&apos;',
        rate: '+15%',
      },
    ]);
    expect(getNeuralTtsCacheSize()).toBe(1);

    const second = await synthesizeNeuralTts(
      {
        text: 'Lec <1> & "hi" \'ok\'',
        voice: 'hi-IN-SwaraNeural',
        rate: 1.15,
      },
      {
        createClient: () => {
          throw new Error('Should not create client on cache hit');
        },
      },
    );

    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.cached).toBe(true);
      expect(second.audioBase64).toBe(first.ok ? first.audioBase64 : '');
    }
  });

  test('maps Devanagari text on en-IN voices to Hindi neural counterparts cleanly', async () => {
    expect(NEURAL_TTS_TIMEOUT_MS).toBeGreaterThanOrEqual(6000);
    expect(
      resolveEffectiveNeuralVoice('en-IN-NeerjaNeural', 'सेशन शुरू हो गया है'),
    ).toBe('hi-IN-SwaraNeural');
    expect(
      resolveEffectiveNeuralVoice('en-IN-PrabhatNeural', 'सेशन शुरू हो गया है'),
    ).toBe('hi-IN-MadhurNeural');
    expect(
      resolveEffectiveNeuralVoice('en-IN-NeerjaNeural', 'Session started'),
    ).toBe('en-IN-NeerjaNeural');

    const usedVoices: string[] = [];
    const res = await synthesizeNeuralTts(
      { text: 'सेशन शुरू', voice: 'en-IN-NeerjaNeural', rate: 1.05 },
      {
        createClient: () =>
          createMockNeuralClient({
            chunks: [Buffer.from('ok-hindi-audio')],
            onInvoke: ({ voice }) => usedVoices.push(voice),
          }),
      },
    );
    expect(res.ok).toBe(true);
    expect(usedVoices).toEqual(['hi-IN-SwaraNeural']);
  });

  test('times out cleanly when Neural TTS hangs and enforces voice/rate/empty-text guards', async () => {
    expect(sanitizeNeuralVoice('invalid-voice')).toBe('hi-IN-SwaraNeural');
    expect(sanitizeNeuralVoice('hi-IN-MadhurNeural')).toBe('hi-IN-MadhurNeural');
    expect(formatProsodyRate(0.5)).toBe('-15%');
    expect(formatProsodyRate(1.9)).toBe('+35%');

    const emptyRes = await synthesizeNeuralTts({ text: '   ' });
    expect(emptyRes).toEqual({ ok: false, error: 'Empty TTS text' });

    let closed = false;
    const timeoutRes = await synthesizeNeuralTts(
      { text: 'Namaste' },
      {
        timeoutMs: 220,
        createClient: () =>
          createMockNeuralClient({
            hangForever: true,
            onClose: () => {
              closed = true;
            },
          }),
      },
    );

    expect(timeoutRes.ok).toBe(false);
    if ('error' in timeoutRes) {
      expect(timeoutRes.error).toContain('timed out');
    }
    expect(closed).toBe(true);
  });

  test('detects spoken reply language accurately and formats concise Hindi/English replies', () => {
    expect(detectSpokenReplyLanguage('आज का गोल 6 घंटे कर दिया', 'auto')).toBe(
      'hindi',
    );
    expect(detectSpokenReplyLanguage('zen mode chalu karo', 'auto')).toBe(
      'hindi',
    );
    expect(detectSpokenReplyLanguage('timer pause the session', 'auto')).toBe(
      'english',
    );
    expect(detectSpokenReplyLanguage('timer pause', 'hindi')).toBe('hindi');
    expect(detectSpokenReplyLanguage('सेशन शुरू करो', 'english')).toBe(
      'english',
    );

    expect(
      formatVoiceReply('goal_set', { duration: '6 घंटे' }, 'hindi'),
    ).toBe('आज का गोल 6 घंटे कर दिया।');
    expect(
      formatVoiceReply('nudge_snooze', { minutes: 45 }, 'hindi'),
    ).toBe('आइडल नज 45 मिनट के लिए स्नूज़।');
    expect(formatVoiceReply('zen_on', {}, 'english')).toBe('Zen mode on.');

    expect(
      resolveTtsConfigFromSettings({
        tts_engine: 'system',
        tts_voice: 'hi-IN-MadhurNeural',
        tts_rate: '1.2',
        tts_reply_language: 'hindi',
      }),
    ).toEqual({
      engine: 'system',
      voice: 'hi-IN-MadhurNeural',
      rate: 1.2,
      replyLanguage: 'hindi',
    });
  });

  test('plays Neural TTS MP3 cleanly, revokes ObjectURL, and toggles playback mute on completion', async () => {
    const muteHistory: boolean[] = [];
    const revokedUrls: string[] = [];
    let played = false;
    let completedCount = 0;

    registerPlaybackMuteHandler((muted) => muteHistory.push(muted));

    URL.createObjectURL = () => 'blob:lapwork-mock-audio';
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };

    class MockAudio {
      src: string;
      duration = 0.8;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onplaying: (() => void) | null = null;
      constructor(src = '') {
        this.src = src;
      }
      pause() {}
      async play() {
        played = true;
        this.onplaying?.();
        setTimeout(() => {
          this.onended?.();
        }, 20);
      }
    }

    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        electronAPI: {
          synthesizeNeuralTts: async () => ({
            ok: true as const,
            audioBase64: Buffer.from('mock-mp3-data').toString('base64'),
            mimeType: 'audio/mpeg' as const,
            cached: false,
          }),
        },
      },
    });

    const started = speakFeedback('पॉज़ कर दिया।', true, Date.now(), 2000, () => {
      completedCount += 1;
    });
    expect(started).toBe(true);
    expect(muteHistory[0]).toBe(true);

    await new Promise((r) => setTimeout(r, 430));

    expect(played).toBe(true);
    expect(completedCount).toBe(1);
    expect(revokedUrls).toEqual(['blob:lapwork-mock-audio']);
    expect(muteHistory[muteHistory.length - 1]).toBe(false);
  });

  test('falls back silently to Web Speech when Neural TTS fails or offline', async () => {
    const muteHistory: boolean[] = [];
    const spokenTexts: string[] = [];
    let completedCount = 0;

    registerPlaybackMuteHandler((muted) => muteHistory.push(muted));

    URL.createObjectURL = () => 'blob:unused';
    URL.revokeObjectURL = () => {};

    class MockAudio {
      pause() {}
      async play() {}
    }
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

    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    });
    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
      configurable: true,
      writable: true,
      value: MockUtterance,
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        electronAPI: {
          synthesizeNeuralTts: async () => ({
            ok: false as const,
            error: 'Offline or service unreachable',
          }),
        },
        speechSynthesis: {
          cancel: () => {},
          speak: (u: MockUtterance) => {
            spokenTexts.push(u.text);
            u.onstart?.();
            setTimeout(() => u.onend?.(), 15);
          },
        },
      },
    });

    const started = speakFeedback('Paused.', true, Date.now(), 2000, () => {
      completedCount += 1;
    });
    expect(started).toBe(true);

    await new Promise((r) => setTimeout(r, 430));

    expect(spokenTexts).toEqual(['Paused.']);
    expect(completedCount).toBe(1);
    expect(muteHistory[0]).toBe(true);
    expect(muteHistory[muteHistory.length - 1]).toBe(false);
  });
});
