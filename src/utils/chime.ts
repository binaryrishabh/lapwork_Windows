import {
  beginPlaybackMute,
  schedulePlaybackUnmute,
} from '../services/ttsService';

let chimeAudioCtx: AudioContext | null = null;

function getChimeAudioContext(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    if (!chimeAudioCtx || chimeAudioCtx.state === 'closed') {
      chimeAudioCtx = new AudioCtx();
    }
    if (chimeAudioCtx.state === 'suspended') {
      void chimeAudioCtx.resume().catch(() => {});
    }
    return chimeAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Plays a gentle rising two-tone chime (~140ms) when the wake word enters Awake mode.
 */
export function playWakeChime(): void {
  try {
    const ctx = getChimeAudioContext();
    if (!ctx) return;
    beginPlaybackMute(6000);

    const now = ctx.currentTime;

    // First crisp rising sine note (D5)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.exponentialRampToValueAtTime(0.14, now + 0.014);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.08);

    // Second warm triangle overtone (A5)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(880, now + 0.055);
    gain2.gain.setValueAtTime(0.0001, now + 0.055);
    gain2.gain.exponentialRampToValueAtTime(0.14, now + 0.072);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.055);
    osc2.stop(now + 0.145);
    schedulePlaybackUnmute(145 + 700);
  } catch {
    schedulePlaybackUnmute(700);
  }
}

/**
 * Plays a subtle descending tone (~100ms) when the 8s Awake window expires cleanly.
 */
export function playSleepChime(): void {
  try {
    const ctx = getChimeAudioContext();
    if (!ctx) return;
    beginPlaybackMute(6000);

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.exponentialRampToValueAtTime(349.23, now + 0.095);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.07, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
    schedulePlaybackUnmute(110 + 700);
  } catch {
    schedulePlaybackUnmute(700);
  }
}
