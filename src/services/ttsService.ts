import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';

const TAIL_BUFFER_MS = 350;
const TTS_SAFETY_TIMEOUT_MS = 8000;
const PLAYBACK_UNMUTE_DELAY_MS = 350;
const PLAYBACK_MUTE_MAX_MS = 6000;

let speakingNow = false;
let lastSpokenUntilEpochMs = 0;
let safetyTimeoutId: ReturnType<typeof setTimeout> | null = null;
let playbackUnmuteTimerId: ReturnType<typeof setTimeout> | null = null;
let playbackMaxMuteTimerId: ReturnType<typeof setTimeout> | null = null;
let playbackMuteHandler: ((muted: boolean) => void) | null = null;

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
  playbackMaxMuteTimerId = setTimeout(() => {
    playbackMaxMuteTimerId = null;
    playbackUnmuteTimerId = null;
    try {
      playbackMuteHandler?.(false);
    } catch {
      // ignore
    }
  }, Math.max(200, maxMs));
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
  clearSafetyTimer();
  clearPlaybackMuteTimers();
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

export function speakFeedback(
  text: string,
  enabled: boolean,
  nowMs: number = Date.now(),
  safetyTimeoutMs: number = TTS_SAFETY_TIMEOUT_MS,
  onSpeechComplete?: () => void,
): boolean {
  const clean = (text || '').trim();
  if (!enabled || !clean) {
    onSpeechComplete?.();
    return false;
  }

  let finishedOnce = false;
  const notifyComplete = () => {
    if (finishedOnce) return;
    finishedOnce = true;
    try {
      onSpeechComplete?.();
    } catch {
      // ignore callback errors
    }
  };

  if (isAndroidNative()) {
    // LapworkVoicePlugin destroys SpeechRecognizer during TTS playback and restarts after onDone(),
    // so Android must NOT apply the long 2–8.8s JS speech duration window.
    speakingNow = true;
    clearSafetyTimer();
    safetyTimeoutId = setTimeout(() => {
      speakingNow = false;
      safetyTimeoutId = null;
      notifyComplete();
    }, Math.max(1, safetyTimeoutMs));

    void getLapworkVoicePlugin()
      .speak({ text: clean })
      .then(() => {
        clearSafetyTimer();
        speakingNow = false;
        suppressVoiceForMs(350);
        notifyComplete();
      })
      .catch(() => {
        clearSafetyTimer();
        speakingNow = false;
        notifyComplete();
      });
    return true;
  }

  const estimatedSpeechMs = Math.min(8000, Math.max(1200, clean.length * 65));
  suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, nowMs);

  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    notifyComplete();
    return false;
  }

  try {
    clearSafetyTimer();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = 1.04;
    utterance.pitch = 1.0;

    speakingNow = true;
    beginPlaybackMute(PLAYBACK_MUTE_MAX_MS);
    safetyTimeoutId = setTimeout(() => {
      speakingNow = false;
      safetyTimeoutId = null;
      schedulePlaybackUnmute(PLAYBACK_UNMUTE_DELAY_MS);
      notifyComplete();
    }, Math.max(1, safetyTimeoutMs));

    utterance.onstart = () => {
      speakingNow = true;
      beginPlaybackMute(PLAYBACK_MUTE_MAX_MS);
      suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, Date.now());
    };
    const handleEnd = () => {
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
