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
    schedulePlaybackUnmute(145 + 350);
  } catch {
    schedulePlaybackUnmute(350);
  }
}

/**
 * Plays a calm two-note bell (~350ms) when a Pomodoro focus block finishes.
 * Protected via beginPlaybackMute/schedulePlaybackUnmute so Silero VAD ignores speaker output.
 */
export function playBlockCompleteChime(): void {
  try {
    const ctx = getChimeAudioContext();
    if (!ctx) return;
    beginPlaybackMute(6000);

    const now = ctx.currentTime;
    const notes = [
      { freq: 523.25, delay: 0, dur: 0.19, type: 'sine' as OscillatorType },
      { freq: 659.25, delay: 0.14, dur: 0.24, type: 'triangle' as OscillatorType },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, now + n.delay);
      gain.gain.setValueAtTime(0.0001, now + n.delay);
      gain.gain.exponentialRampToValueAtTime(0.13, now + n.delay + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.delay);
      osc.stop(now + n.delay + n.dur + 0.01);
    }
    schedulePlaybackUnmute(420 + 350);
  } catch {
    schedulePlaybackUnmute(350);
  }
}

/**
 * Plays a bright gentle return-to-study chime (~300ms) when a Break timer finishes.
 * Protected via beginPlaybackMute/schedulePlaybackUnmute so Silero VAD ignores speaker output.
 */
export function playBreakCompleteChime(): void {
  try {
    const ctx = getChimeAudioContext();
    if (!ctx) return;
    beginPlaybackMute(6000);

    const now = ctx.currentTime;
    const notes = [
      { freq: 587.33, delay: 0, dur: 0.14, type: 'sine' as OscillatorType },
      { freq: 880, delay: 0.11, dur: 0.2, type: 'sine' as OscillatorType },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, now + n.delay);
      gain.gain.setValueAtTime(0.0001, now + n.delay);
      gain.gain.exponentialRampToValueAtTime(0.12, now + n.delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.delay);
      osc.stop(now + n.delay + n.dur + 0.01);
    }
    schedulePlaybackUnmute(360 + 350);
  } catch {
    schedulePlaybackUnmute(350);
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
    schedulePlaybackUnmute(110 + 350);
  } catch {
    schedulePlaybackUnmute(350);
  }
}
