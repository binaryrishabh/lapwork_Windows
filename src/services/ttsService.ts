import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';

const TAIL_BUFFER_MS = 800;

let speakingNow = false;
let lastSpokenUntilEpochMs = 0;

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
): boolean {
  const clean = (text || '').trim();
  if (!enabled || !clean) return false;

  const estimatedSpeechMs = Math.min(8000, Math.max(1200, clean.length * 65));
  suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, nowMs);

  if (isAndroidNative()) {
    void getLapworkVoicePlugin()
      .speak({ text: clean })
      .catch(() => {
        // Ignore Android TTS errors
      });
    return true;
  }

  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    return false;
  }

  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = 1.04;
    utterance.pitch = 1.0;

    speakingNow = true;
    utterance.onstart = () => {
      speakingNow = true;
      suppressVoiceForMs(estimatedSpeechMs + TAIL_BUFFER_MS, Date.now());
    };
    const handleEnd = () => {
      speakingNow = false;
      lastSpokenUntilEpochMs = Date.now() + TAIL_BUFFER_MS;
    };
    utterance.onend = handleEnd;
    utterance.onerror = handleEnd;

    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    speakingNow = false;
    return false;
  }
}
