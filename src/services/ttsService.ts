import type { NeuralTtsVoice } from '../types/global';
import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';

const TAIL_BUFFER_MS = 350;
const TTS_SAFETY_TIMEOUT_MS = 6000;
const PLAYBACK_UNMUTE_DELAY_MS = 350;
export const PLAYBACK_MUTE_MAX_MS = 6000;

export type TtsEngineMode = 'neural' | 'system';
export type NeuralTtsVoiceId = NeuralTtsVoice;
export type TtsReplyLanguage = 'auto' | 'hindi' | 'english';

export interface TtsPlaybackConfig {
  engine: TtsEngineMode;
  voice: NeuralTtsVoiceId;
  rate: number;
  replyLanguage: TtsReplyLanguage;
}

export const NEURAL_TTS_VOICE_OPTIONS: ReadonlyArray<{
  id: NeuralTtsVoiceId;
  label: string;
  locale: 'hi-IN' | 'en-IN';
}> = [
  { id: 'hi-IN-SwaraNeural', label: 'Swara · Hindi & Hinglish (Natural Female)', locale: 'hi-IN' },
  { id: 'hi-IN-MadhurNeural', label: 'Madhur · Hindi & Hinglish (Natural Male)', locale: 'hi-IN' },
  { id: 'en-IN-NeerjaNeural', label: 'Neerja · Indian English (Female)', locale: 'en-IN' },
  { id: 'en-IN-PrabhatNeural', label: 'Prabhat · Indian English (Male)', locale: 'en-IN' },
] as const;

let currentTtsConfig: TtsPlaybackConfig = {
  engine: 'neural',
  voice: 'hi-IN-SwaraNeural',
  rate: 1.05,
  replyLanguage: 'auto',
};

let speakingNow = false;
let lastSpokenUntilEpochMs = 0;
let safetyTimeoutId: ReturnType<typeof setTimeout> | null = null;
let playbackUnmuteTimerId: ReturnType<typeof setTimeout> | null = null;
let playbackMaxMuteTimerId: ReturnType<typeof setTimeout> | null = null;
let playbackMuteHandler: ((muted: boolean) => void) | null = null;

let activeNeuralAudio: HTMLAudioElement | null = null;
let activeNeuralObjectUrl: string | null = null;
let activeSpeechCompleteFn: (() => void) | null = null;
let playbackSequence = 0;

export function sanitizeNeuralTtsVoice(raw?: string | null): NeuralTtsVoiceId {
  const cleaned = (raw || '').trim() as NeuralTtsVoiceId;
  return NEURAL_TTS_VOICE_OPTIONS.some((v) => v.id === cleaned)
    ? cleaned
    : 'hi-IN-SwaraNeural';
}

export function sanitizeTtsRate(raw?: number | string | null): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1.05;
  return Math.round(Math.min(1.35, Math.max(0.85, num)) * 100) / 100;
}

export function sanitizeTtsReplyLanguage(raw?: string | null): TtsReplyLanguage {
  if (raw === 'hindi' || raw === 'english' || raw === 'auto') return raw;
  return 'auto';
}

export function resolveTtsConfigFromSettings(
  settings: Record<string, string>,
): TtsPlaybackConfig {
  return {
    engine: settings.tts_engine === 'system' ? 'system' : 'neural',
    voice: sanitizeNeuralTtsVoice(settings.tts_voice),
    rate: sanitizeTtsRate(settings.tts_rate),
    replyLanguage: sanitizeTtsReplyLanguage(settings.tts_reply_language),
  };
}

export function setTtsConfig(partial: Partial<TtsPlaybackConfig>): void {
  currentTtsConfig = {
    engine:
      partial.engine === 'system' || partial.engine === 'neural'
        ? partial.engine
        : currentTtsConfig.engine,
    voice:
      partial.voice !== undefined
        ? sanitizeNeuralTtsVoice(partial.voice)
        : currentTtsConfig.voice,
    rate:
      partial.rate !== undefined
        ? sanitizeTtsRate(partial.rate)
        : currentTtsConfig.rate,
    replyLanguage:
      partial.replyLanguage !== undefined
        ? sanitizeTtsReplyLanguage(partial.replyLanguage)
        : currentTtsConfig.replyLanguage,
  };
}

export function getTtsConfig(): TtsPlaybackConfig {
  return { ...currentTtsConfig };
}

export function stopActiveNeuralAudio(): void {
  if (activeNeuralAudio) {
    try {
      activeNeuralAudio.onended = null;
      activeNeuralAudio.onerror = null;
      activeNeuralAudio.pause();
      activeNeuralAudio.src = '';
    } catch {
      // ignore
    }
    activeNeuralAudio = null;
  }
  if (activeNeuralObjectUrl) {
    try {
      URL.revokeObjectURL(activeNeuralObjectUrl);
    } catch {
      // ignore
    }
    activeNeuralObjectUrl = null;
  }
}

function clearSafetyTimer(): void {
  if (safetyTimeoutId !== null) {
    clearTimeout(safetyTimeoutId);
    safetyTimeoutId = null;
  }
}

function clearPlaybackMuteTimers(): void {
  if (playbackUnmuteTimerId !== null) {
    clearTimeout(playbackUnmuteTimerId);
    playbackUnmuteTimerId = null;
  }
  if (playbackMaxMuteTimerId !== null) {
    clearTimeout(playbackMaxMuteTimerId);
    playbackMaxMuteTimerId = null;
  }
}

export function registerPlaybackMuteHandler(
  handler: ((muted: boolean) => void) | null,
): void {
  playbackMuteHandler = handler;
}

export function beginPlaybackMute(maxMs: number = PLAYBACK_MUTE_MAX_MS): void {
  clearPlaybackMuteTimers();
  try {
    playbackMuteHandler?.(true);
  } catch {
    // ignore
  }
  const effectiveMaxMs = Math.max(10, Math.min(maxMs, PLAYBACK_MUTE_MAX_MS));
  playbackMaxMuteTimerId = setTimeout(() => {
    playbackMaxMuteTimerId = null;
    playbackUnmuteTimerId = null;
    clearSafetyTimer();
    stopActiveNeuralAudio();
    speakingNow = false;
    lastSpokenUntilEpochMs = 0;
    try {
      playbackMuteHandler?.(false);
    } catch {
      // ignore
    }
    const cb = activeSpeechCompleteFn;
    activeSpeechCompleteFn = null;
    try {
      cb?.();
    } catch {
      // ignore
    }
  }, effectiveMaxMs);
}

export function schedulePlaybackUnmute(
  delayMs: number = PLAYBACK_UNMUTE_DELAY_MS,
): void {
  if (playbackUnmuteTimerId !== null) {
    clearTimeout(playbackUnmuteTimerId);
  }
  playbackUnmuteTimerId = setTimeout(() => {
    clearPlaybackMuteTimers();
    if (!speakingNow) {
      try {
        playbackMuteHandler?.(false);
      } catch {
        // ignore
      }
    }
  }, Math.max(0, delayMs));
}

export function isSpeaking(nowMs: number = Date.now()): boolean {
  return speakingNow || nowMs < lastSpokenUntilEpochMs;
}

export function getLastSpokenUntilEpochMs(): number {
  return lastSpokenUntilEpochMs;
}

export function suppressVoiceForMs(
  durationMs: number,
  nowMs: number = Date.now(),
): void {
  const until = nowMs + Math.max(0, durationMs);
  if (until > lastSpokenUntilEpochMs) {
    lastSpokenUntilEpochMs = until;
  }
}

export function resetTtsSuppression(): void {
  playbackSequence += 1;
  clearSafetyTimer();
  clearPlaybackMuteTimers();
  stopActiveNeuralAudio();
  activeSpeechCompleteFn = null;
  speakingNow = false;
  lastSpokenUntilEpochMs = 0;
  try {
    playbackMuteHandler?.(false);
  } catch {
    // ignore
  }
}

export function formatDurationForSpeech(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms || 0));
  const totalMinutes = Math.round(safeMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours} hour${hours === 1 ? '' : 's'} and ${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  if (hours > 0) {
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function formatDurationForHindiSpeech(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms || 0));
  const totalMinutes = Math.round(safeMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours} घंटे ${minutes} मिनट`;
  }
  if (hours > 0) {
    return `${hours} घंटे`;
  }
  return `${minutes} मिनट`;
}

const HINGLISH_HINT_RE =
  /\b(?:karo|kar\s+do|kholo|chalu|band|banao|rakh|laga|lagao|hata|hatao|wapas|aaj|kitni|kitna|padhai|pichla|pichle|badhao|khatam|ruk|ruko|aur|mein|haan|shuru|isko|bhi|ghante|ghanta|nudge|ka\s+naam|naam|karke)\b/i;

export function detectSpokenReplyLanguage(
  transcript?: string,
  replyLanguage: TtsReplyLanguage = currentTtsConfig.replyLanguage,
): 'hindi' | 'english' {
  if (replyLanguage === 'hindi') return 'hindi';
  if (replyLanguage === 'english') return 'english';
  const raw = (transcript || '').trim();
  if (!raw) return 'english';
  if (/[\u0900-\u097F]/.test(raw) || HINGLISH_HINT_RE.test(raw)) {
    return 'hindi';
  }
  return 'english';
}

export type VoiceReplyKey =
  | 'started'
  | 'paused'
  | 'resumed'
  | 'saved_undo'
  | 'discarded_undo'
  | 'undone'
  | 'goal_set'
  | 'zen_on'
  | 'zen_off'
  | 'nudge_on'
  | 'nudge_off'
  | 'nudge_snooze'
  | 'tts_voice_set'
  | 'today_total'
  | 'staging_pushed'
  | 'staging_error';

export function formatVoiceReply(
  key: VoiceReplyKey,
  params: {
    title?: string;
    duration?: string;
    minutes?: number;
    count?: number;
  } = {},
  lang: 'hindi' | 'english' = 'english',
): string {
  const isHi = lang === 'hindi';
  const title = (params.title || '').trim();
  const dur = (params.duration || '').trim();
  const mins = params.minutes ?? 0;
  const count = params.count ?? 0;

  switch (key) {
    case 'started':
      return isHi
        ? title
          ? `${title} शुरू।`
          : 'सेशन शुरू।'
        : title
          ? `Started ${title}.`
          : 'Started.';
    case 'paused':
      return isHi ? 'पॉज़ कर दिया।' : 'Paused.';
    case 'resumed':
      return isHi ? 'फिर से शुरू।' : 'Resumed.';
    case 'saved_undo':
      return isHi
        ? title
          ? `${title} सेव किया, अनडू बोल सकते हो।`
          : 'सेशन सेव किया, अनडू बोल सकते हो।'
        : title
          ? `Saved ${title}. Say undo.`
          : 'Saved. Say undo.';
    case 'discarded_undo':
      return isHi
        ? 'डिस्कार्ड किया, अनडू बोल सकते हो।'
        : 'Discarded. Say undo.';
    case 'undone':
      return isHi ? 'वापस आ गया।' : 'Restored.';
    case 'goal_set':
      return isHi
        ? `आज का गोल ${dur} कर दिया।`
        : `Daily goal set to ${dur}.`;
    case 'zen_on':
      return isHi ? 'ज़ेन मोड ऑन।' : 'Zen mode on.';
    case 'zen_off':
      return isHi ? 'ज़ेन मोड ऑफ।' : 'Zen mode off.';
    case 'nudge_on':
      return isHi ? 'आइडल नज ऑन।' : 'Idle nudge enabled.';
    case 'nudge_off':
      return isHi ? 'आइडल नज बंद।' : 'Idle nudge disabled.';
    case 'nudge_snooze':
      return isHi
        ? `आइडल नज ${mins} मिनट के लिए स्नूज़।`
        : `Idle nudge snoozed for ${mins} minutes.`;
    case 'tts_voice_set':
      return isHi ? 'आवाज़ अपडेट हो गई।' : 'Voice updated.';
    case 'today_total':
      return isHi ? `आज कुल ${dur} पढ़ाई हुई।` : `Today total is ${dur}.`;
    case 'staging_pushed':
      return isHi
        ? count > 0
          ? `आज के ${count} सेशन शीट में पुश कर दिए।`
          : 'शीट में लॉग पुश हो गया।'
        : count > 0
          ? `Pushed ${count} saved session${count === 1 ? '' : 's'} to staging sheet.`
          : 'Staging sheet updated.';
    case 'staging_error':
      return isHi ? 'शीट पुश नहीं हो पाया।' : 'Staging push failed.';
  }
}

function base64ToMp3Blob(base64: string): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'audio/mpeg' });
}

function speakViaWebSpeech(
  clean: string,
  rate: number,
  estimatedSpeechMs: number,
  safetyTimeoutMs: number,
  seq: number,
  notifyComplete: () => void,
): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    speakingNow = false;
    schedulePlaybackUnmute(0);
    notifyComplete();
    return false;
  }

  try {
    clearSafetyTimer();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = Math.min(1.35, Math.max(0.85, rate));
    utterance.pitch = 1.0;

    speakingNow = true;
    beginPlaybackMute(PLAYBACK_MUTE_MAX_MS);
    safetyTimeoutId = setTimeout(() => {
      if (seq !== playbackSequence) return;
      speakingNow = false;
      safetyTimeoutId = null;
      schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
      notifyComplete();
    }, Math.max(1, safetyTimeoutMs));

    utterance.onstart = () => {
      if (seq !== playbackSequence) return;
      speakingNow = true;
      beginPlaybackMute(PLAYBACK_MUTE_MAX_MS);
      suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, Date.now());
    };
    const handleEnd = () => {
      if (seq !== playbackSequence) return;
      clearSafetyTimer();
      speakingNow = false;
      lastSpokenUntilEpochMs = Date.now() + TAIL_BUFFER_MS;
      schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
      notifyComplete();
    };
    utterance.onend = handleEnd;
    utterance.onerror = handleEnd;

    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    clearSafetyTimer();
    speakingNow = false;
    schedulePlaybackUnmute(0);
    notifyComplete();
    return false;
  }
}

export function speakFeedback(
  text: string,
  enabled: boolean,
  nowMs: number = Date.now(),
  safetyTimeoutMs: number = TTS_SAFETY_TIMEOUT_MS,
  onSpeechComplete?: () => void,
  overrideConfig?: Partial<TtsPlaybackConfig> & {
    onDiagnostic?: (info: {
      source: 'neural' | 'system';
      error?: string;
    }) => void;
  },
): boolean {
  const clean = (text || '').trim();
  if (!enabled || !clean) {
    onSpeechComplete?.();
    return false;
  }

  const seq = ++playbackSequence;
  stopActiveNeuralAudio();

  let finishedOnce = false;
  const notifyComplete = () => {
    if (finishedOnce) return;
    finishedOnce = true;
    if (activeSpeechCompleteFn === notifyComplete) {
      activeSpeechCompleteFn = null;
    }
    try {
      onSpeechComplete?.();
    } catch {
      // ignore callback errors
    }
  };
  activeSpeechCompleteFn = notifyComplete;

  if (isAndroidNative()) {
    speakingNow = true;
    clearSafetyTimer();
    safetyTimeoutId = setTimeout(() => {
      if (seq !== playbackSequence) return;
      speakingNow = false;
      safetyTimeoutId = null;
      notifyComplete();
    }, Math.max(1, safetyTimeoutMs));

    void getLapworkVoicePlugin()
      .speak({ text: clean })
      .then(() => {
        if (seq !== playbackSequence) return;
        clearSafetyTimer();
        speakingNow = false;
        suppressVoiceForMs(350);
        notifyComplete();
      })
      .catch(() => {
        if (seq !== playbackSequence) return;
        clearSafetyTimer();
        speakingNow = false;
        notifyComplete();
      });
    return true;
  }

  const onDiagnostic = overrideConfig?.onDiagnostic;
  const cfg: TtsPlaybackConfig = {
    ...currentTtsConfig,
    ...overrideConfig,
  };
  const estimatedSpeechMs = Math.min(8000, Math.max(1200, clean.length * 65));
  suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, nowMs);

  const isOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;
  const canUseNeural =
    cfg.engine === 'neural' &&
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.synthesizeNeuralTts === 'function' &&
    typeof Audio !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    !isOffline;

  if (canUseNeural) {
    const synthFn = window.electronAPI!.synthesizeNeuralTts!;
    speakingNow = true;
    clearSafetyTimer();
    beginPlaybackMute(PLAYBACK_MUTE_MAX_MS);

    safetyTimeoutId = setTimeout(() => {
      if (seq !== playbackSequence) return;
      stopActiveNeuralAudio();
      speakingNow = false;
      safetyTimeoutId = null;
      schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
      notifyComplete();
    }, Math.max(1, safetyTimeoutMs));

    void synthFn({ text: clean, voice: cfg.voice, rate: cfg.rate })
      .then((res) => {
        if (seq !== playbackSequence) return;
        if (!res?.ok || !res.audioBase64) {
          onDiagnostic?.({
            source: 'system',
            error:
              (res && 'error' in res ? res.error : undefined) ||
              'Neural TTS returned empty audio',
          });
          speakViaWebSpeech(
            clean,
            cfg.rate,
            estimatedSpeechMs,
            safetyTimeoutMs,
            seq,
            notifyComplete,
          );
          return;
        }

        const blob = base64ToMp3Blob(res.audioBase64);
        const objUrl = URL.createObjectURL(blob);
        activeNeuralObjectUrl = objUrl;
        const audio = new Audio(objUrl);
        activeNeuralAudio = audio;

        const finishAudio = () => {
          if (seq !== playbackSequence) return;
          clearSafetyTimer();
          stopActiveNeuralAudio();
          speakingNow = false;
          lastSpokenUntilEpochMs = Date.now() + TAIL_BUFFER_MS;
          schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
          notifyComplete();
        };

        const fallbackFromAudioError = () => {
          if (seq !== playbackSequence) return;
          onDiagnostic?.({
            source: 'system',
            error: 'Audio playback failed — using system voice',
          });
          stopActiveNeuralAudio();
          speakViaWebSpeech(
            clean,
            cfg.rate,
            estimatedSpeechMs,
            safetyTimeoutMs,
            seq,
            notifyComplete,
          );
        };

        audio.onended = finishAudio;
        audio.onerror = fallbackFromAudioError;
        audio.onplaying = () => {
          if (seq !== playbackSequence) return;
          onDiagnostic?.({ source: 'neural' });
          speakingNow = true;
          const durMs =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.round(audio.duration * 1000)
              : estimatedSpeechMs;
          const playbackSafetyMs = Math.max(4000, durMs + 1500);
          clearSafetyTimer();
          safetyTimeoutId = setTimeout(() => {
            if (seq !== playbackSequence) return;
            stopActiveNeuralAudio();
            speakingNow = false;
            safetyTimeoutId = null;
            schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
            notifyComplete();
          }, playbackSafetyMs);
          beginPlaybackMute(Math.max(PLAYBACK_MUTE_MAX_MS, playbackSafetyMs));
          suppressVoiceForMs(durMs + TAIL_BUFFER_MS, Date.now());
        };

        void audio.play().catch(fallbackFromAudioError);
      })
      .catch((err) => {
        if (seq !== playbackSequence) return;
        onDiagnostic?.({
          source: 'system',
          error: err instanceof Error ? err.message : String(err),
        });
        speakViaWebSpeech(
          clean,
          cfg.rate,
          estimatedSpeechMs,
          safetyTimeoutMs,
          seq,
          notifyComplete,
        );
      });

    return true;
  }

  if (cfg.engine === 'neural' && isOffline) {
    onDiagnostic?.({
      source: 'system',
      error: 'Offline — using system voice',
    });
  } else {
    onDiagnostic?.({ source: 'system' });
  }

  return speakViaWebSpeech(
    clean,
    cfg.rate,
    estimatedSpeechMs,
    safetyTimeoutMs,
    seq,
    notifyComplete,
  );
}
