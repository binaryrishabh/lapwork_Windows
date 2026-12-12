import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';

const TAIL_BUFFER_MS = 800;
const TTS_SAFETY_TIMEOUT_MS = 8000;

let speakingNow = false;
let lastSpokenUntilEpochMs = 0;
let safetyTimeoutId: ReturnType<typeof setTimeout> | null = null;

function clearSafetyTimer(): void {
  if (safetyTimeoutId !== null) {
    clearTimeout(safetyTimeoutId);
    safetyTimeoutId = null;
  }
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
  speakingNow = false;
  lastSpokenUntilEpochMs = 0;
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
): boolean {
  const clean = (text || '').trim();
  if (!enabled || !clean) return false;

  if (isAndroidNative()) {
    // LapworkVoicePlugin destroys SpeechRecognizer during TTS playback and restarts after onDone(),
    // so Android must NOT apply the long 2–8.8s JS speech duration window.
    speakingNow = true;
    clearSafetyTimer();
    safetyTimeoutId = setTimeout(() => {
      speakingNow = false;
      safetyTimeoutId = null;
    }, Math.max(1, safetyTimeoutMs));

    void getLapworkVoicePlugin()
      .speak({ text: clean })
      .then(() => {
        clearSafetyTimer();
        speakingNow = false;
        suppressVoiceForMs(350);
      })
      .catch(() => {
        clearSafetyTimer();
        speakingNow = false;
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
    return false;
  }

  try {
    clearSafetyTimer();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = 1.04;
    utterance.pitch = 1.0;

    speakingNow = true;
    safetyTimeoutId = setTimeout(() => {
      speakingNow = false;
      safetyTimeoutId = null;
    }, Math.max(1, safetyTimeoutMs));

    utterance.onstart = () => {
      speakingNow = true;
      suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, Date.now());
    };
    const handleEnd = () => {
      clearSafetyTimer();
      speakingNow = false;
      lastSpokenUntilEpochMs = Date.now() + TAIL_BUFFER_MS;
    };
    utterance.onend = handleEnd;
    utterance.onerror = handleEnd;

    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    clearSafetyTimer();
    speakingNow = false;
    return false;
  }
}
