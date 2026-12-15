import * as ort from 'onnxruntime-web/wasm';
import type { VoiceMicSensitivity } from './voskVoiceEngine';

const TARGET_SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 512; // 32ms @ 16kHz (required by Silero VAD v5)
const DEFAULT_ONSET_PROB = 0.34;
const DEFAULT_RELEASE_PROB = 0.22;
const PRE_ROLL_FRAMES = 12; // ~384ms
const MIN_SPEECH_FRAMES = 5; // ~160ms
export const STANDBY_END_SILENCE_FRAMES = 20; // ~640ms snappy capture
export const AWAKE_END_SILENCE_FRAMES = 38; // ~1.22s balanced Hindi pause tolerance
export const AWAKE_MAX_SPEECH_MS = 18000;
const MAX_STANDBY_FRAMES = Math.ceil(6000 / 32); // 6.0s chatter cap
const MAX_AWAKE_FRAMES = Math.ceil(AWAKE_MAX_SPEECH_MS / 32); // 18s full sentence cap

export const STANDBY_MIN_DURATION_MS = 160;
export const STANDBY_MIN_RMS_DB = -50;
export const AWAKE_MIN_DURATION_MS = 160;
export const AWAKE_MIN_RMS_DB = -52;
const WORKLET_STALL_TIMEOUT_MS = 15_000;

export interface SileroSensitivityProfile {
  sensitivity: VoiceMicSensitivity;
  gain: number;
  onsetProb: number;
  releaseProb: number;
  standbyMinRmsDb: number;
  awakeMinRmsDb: number;
}

const SILERO_SENSITIVITY_PROFILES: Record<
  VoiceMicSensitivity,
  SileroSensitivityProfile
> = {
  normal: {
    sensitivity: 'normal',
    gain: 1.0,
    onsetProb: DEFAULT_ONSET_PROB,
    releaseProb: DEFAULT_RELEASE_PROB,
    standbyMinRmsDb: STANDBY_MIN_RMS_DB,
    awakeMinRmsDb: AWAKE_MIN_RMS_DB,
  },
  high: {
    sensitivity: 'high',
    gain: 1.6,
    onsetProb: 0.28,
    releaseProb: 0.18,
    standbyMinRmsDb: -54,
    awakeMinRmsDb: -56,
  },
  max: {
    sensitivity: 'max',
    gain: 2.4,
    onsetProb: 0.22,
    releaseProb: 0.14,
    standbyMinRmsDb: -58,
    awakeMinRmsDb: -60,
  },
};

export function getSileroSensitivityProfile(
  sensitivity?: VoiceMicSensitivity | string,
): SileroSensitivityProfile {
  if (sensitivity === 'high') return SILERO_SENSITIVITY_PROFILES.high;
  if (sensitivity === 'max') return SILERO_SENSITIVITY_PROFILES.max;
  return SILERO_SENSITIVITY_PROFILES.normal;
}

/**
 * Dead-silence-only guard: never drops normal soft speech;
 * adapts floor cleanly with Mic Sensitivity preset (Normal/High/Max).
 */
export function shouldDiscardSpeechSegment(
  stage: 'off' | 'standby' | 'awake',
  metrics: {
    speechDurationMs: number;
    speechRmsDb: number;
  },
  sensitivity?: VoiceMicSensitivity,
): boolean {
  const profile = getSileroSensitivityProfile(sensitivity);
  const minDurationMs =
    stage === 'awake' ? AWAKE_MIN_DURATION_MS : STANDBY_MIN_DURATION_MS;
  const minRmsDb =
    stage === 'awake' ? profile.awakeMinRmsDb : profile.standbyMinRmsDb;
  if (
    !Number.isFinite(metrics.speechDurationMs) ||
    metrics.speechDurationMs < minDurationMs
  ) {
    return true;
  }
  if (
    !Number.isFinite(metrics.speechRmsDb) ||
    metrics.speechRmsDb < minRmsDb
  ) {
    return true;
  }
  return false;
}

export function shouldDiscardStandbySpeech(
  metrics: {
    speechDurationMs: number;
    speechRmsDb: number;
  },
  sensitivity?: VoiceMicSensitivity,
): boolean {
  return shouldDiscardSpeechSegment('standby', metrics, sensitivity);
}

const METER_MIN_DB = -42;
const METER_MAX_DB = -6;

export function getSileroSensitivityGain(
  sensitivity?: VoiceMicSensitivity,
): number {
  return getSileroSensitivityProfile(sensitivity).gain;
}

/**
 * Perceptual dBFS microphone meter curve mapping -42 dB (quiet room) -> 0%
 * up to -6 dB (loud close speech) -> 100%, suppressing room hiss cleanly.
 */
export function rmsToMeterPercent(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const dB = 20 * Math.log10(Math.max(rms, 1e-6));
  if (dB <= METER_MIN_DB) return 0;
  const normalized = ((dB - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB)) * 100;
  return Math.min(100, Math.max(0, Math.round(normalized)));
}

export interface CapturedSpeechSegment {
  pcm16k: Float32Array;
  wavBytes: Uint8Array;
  wavBase64: string;
  durationMs: number;
  speechDurationMs?: number;
  speechRmsDb?: number;
}

export interface SileroVadCallbacks {
  getWakeStage: () => 'off' | 'standby' | 'awake';
  shouldSuppressInput?: () => boolean;
  onSpeechSegment: (segment: CapturedSpeechSegment) => void;
  onSegmentDropped?: (info: {
    reason: 'too-short' | 'too-quiet';
    speechDurationMs: number;
    speechRmsDb: number;
  }) => void;
  onLevel?: (level: number) => void;
  onSpeechStateChange?: (isSpeaking: boolean) => void;
  onStatus?: (message: string) => void;
  onError?: (code: string, message: string) => void;
}

/**
 * DC-offset removal + conservative peak normalization: leaves AGC-balanced
 * clips untouched (peak >= 0.45) and caps boost at 4x (targeting 0.75 peak)
 * so quiet clips gain clarity without amplifying room static.
 */
export function normalizeSpeechClip(samples: Float32Array): Float32Array {
  const len = samples.length;
  if (len === 0) return new Float32Array(0);

  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += samples[i];
  }
  const mean = sum / len;

  const centered = new Float32Array(len);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const val = samples[i] - mean;
    centered[i] = val;
    const abs = Math.abs(val);
    if (abs > peak) peak = abs;
  }

  if (peak <= 1e-5 || peak >= 0.45) {
    return centered;
  }

  const gain = Math.min(4.0, 0.75 / peak);
  if (gain <= 1.001) {
    return centered;
  }

  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const scaled = centered[i] * gain;
    out[i] = scaled > 1 ? 1 : scaled < -1 ? -1 : scaled;
  }
  return out;
}

/**
 * Encode mono Float32 samples [-1, 1] as a standard 44-byte RIFF PCM16 WAV file.
 */
export function encodePcm16Wav(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE,
): Uint8Array {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      bytes[offset + i] = str.charCodeAt(i);
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      true,
    );
    offset += 2;
  }

  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return input;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

function concatFrames(frames: Float32Array[]): Float32Array {
  let total = 0;
  for (const f of frames) total += f.length;
  const out = new Float32Array(total);
  let pos = 0;
  for (const f of frames) {
    out.set(f, pos);
    pos += f.length;
  }
  return out;
}

const WORKLET_CODE = `
class LapworkVadProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(512);
    this.offset = 0;
  }
  process(inputs) {
    const input = inputs && inputs[0] && inputs[0][0];
    if (input && input.length > 0) {
      let idx = 0;
      while (idx < input.length) {
        const space = this.buffer.length - this.offset;
        const count = Math.min(space, input.length - idx);
        this.buffer.set(input.subarray(idx, idx + count), this.offset);
        this.offset += count;
        idx += count;
        if (this.offset >= this.buffer.length) {
          const out = this.buffer;
          this.buffer = new Float32Array(512);
          this.offset = 0;
          this.port.postMessage(out, [out.buffer]);
        }
      }
    }
    return true;
  }
}
registerProcessor('lapwork-vad-processor', LapworkVadProcessor);
`;

export interface AudioPipelineHealthInput {
  audioCtx?: { state?: string; resume?: () => Promise<void> } | null;
  mediaStream?: {
    getAudioTracks?: () => Array<{ readyState?: string; muted?: boolean }>;
  } | null;
  mutedSinceMs?: number;
  nowMs?: number;
  maxMutedGraceMs?: number;
}

export async function ensureAudioPipelineAlive(
  input: AudioPipelineHealthInput,
): Promise<{
  resumedAudio: boolean;
  needsRestart: boolean;
  nextMutedSinceMs: number;
}> {
  const nowMs = input.nowMs ?? Date.now();
  const maxMutedGraceMs = input.maxMutedGraceMs ?? 5000;
  let resumedAudio = false;
  let needsRestart = false;
  let nextMutedSinceMs = input.mutedSinceMs ?? 0;

  if (
    input.audioCtx &&
    (input.audioCtx.state === 'suspended' ||
      (input.audioCtx.state as string) === 'interrupted') &&
    typeof input.audioCtx.resume === 'function'
  ) {
    try {
      await input.audioCtx.resume();
      resumedAudio = true;
    } catch {
      // ignore resume errors while audio device reinitializes
    }
  } else if (input.audioCtx && input.audioCtx.state === 'closed') {
    needsRestart = true;
  }

  const tracks = input.mediaStream?.getAudioTracks?.();
  if (Array.isArray(tracks)) {
    if (tracks.length === 0) {
      needsRestart = true;
    } else {
      const primary = tracks[0];
      if (primary?.readyState === 'ended') {
        needsRestart = true;
        nextMutedSinceMs = 0;
      } else if (primary?.muted === true) {
        if (nextMutedSinceMs === 0) {
          nextMutedSinceMs = nowMs;
        } else if (nowMs - nextMutedSinceMs > maxMutedGraceMs) {
          needsRestart = true;
        }
      } else {
        nextMutedSinceMs = 0;
      }
    }
  }

  return { resumedAudio, needsRestart, nextMutedSinceMs };
}

export class SileroVadEngine {
  private session: ort.InferenceSession | null = null;
  private vadState: ort.Tensor | null = null;
  private srTensor: ort.Tensor | null = null;

  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private micGainNode: GainNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private zeroGain: GainNode | null = null;
  private workletBlobUrl: string | null = null;

  private pendingSamples = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private activeFrames: Float32Array[] = [];
  private activeSpeechFramesCount = 0;
  private activeSpeechSumSq = 0;
  private activeSpeechSampleCount = 0;
  private isSpeaking = false;
  private playbackMuted = false;
  private stage: 'off' | 'standby' | 'awake' = 'standby';
  private silenceFrames = 0;
  private lastLevelEmitMs = 0;
  private lastAudioFrameAtMs = 0;
  private trackMutedSinceMs = 0;
  private running = false;
  private startSeq = 0;
  private inferenceInFlight = false;
  private activeRunPromise: Promise<void> | null = null;
  private droppedBusyFrames = 0;
  private callbacks: SileroVadCallbacks | null = null;
  private currentSileroUrl = '';
  private micSensitivity: VoiceMicSensitivity = 'normal';

  public async ensureAudioAlive(
    nowMs = Date.now(),
  ): Promise<{ resumedAudio: boolean; needsRestart: boolean }> {
    if (!this.running) {
      return { resumedAudio: false, needsRestart: false };
    }
    const result = await ensureAudioPipelineAlive({
      audioCtx: this.audioCtx,
      mediaStream: this.mediaStream,
      mutedSinceMs: this.trackMutedSinceMs,
      nowMs,
      maxMutedGraceMs: 5000,
    });
    this.trackMutedSinceMs = result.nextMutedSinceMs;
    const workletStalled =
      this.lastAudioFrameAtMs > 0 &&
      !this.playbackMuted &&
      !this.callbacks?.shouldSuppressInput?.() &&
      this.audioCtx?.state === 'running' &&
      nowMs - this.lastAudioFrameAtMs > WORKLET_STALL_TIMEOUT_MS;
    return {
      resumedAudio: result.resumedAudio,
      needsRestart: result.needsRestart || workletStalled,
    };
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getDebugStats(): {
    inferenceInFlight: boolean;
    droppedBusyFrames: number;
    hasVadState: boolean;
    hasSrTensor: boolean;
  } {
    return {
      inferenceInFlight: this.inferenceInFlight,
      droppedBusyFrames: this.droppedBusyFrames,
      hasVadState: Boolean(this.vadState),
      hasSrTensor: Boolean(this.srTensor),
    };
  }

  public isPlaybackMuted(): boolean {
    return this.playbackMuted;
  }

  public setStage(stage: 'off' | 'standby' | 'awake'): void {
    this.stage = stage;
  }

  public getStage(): 'off' | 'standby' | 'awake' {
    return this.stage;
  }

  private resolveCurrentStage(): 'off' | 'standby' | 'awake' {
    if (this.stage === 'awake') return 'awake';
    const cbStage = this.callbacks?.getWakeStage?.();
    if (cbStage && cbStage !== 'off') return cbStage;
    return this.stage === 'off' ? 'standby' : this.stage;
  }

  public setPlaybackMuted(muted: boolean): void {
    this.playbackMuted = muted;
    if (muted) {
      this.pendingSamples = new Float32Array(0);
      this.preRoll = [];
      if (this.isSpeaking || this.activeFrames.length > 0 || this.silenceFrames > 0) {
        this.isSpeaking = false;
        this.activeFrames = [];
        this.activeSpeechFramesCount = 0;
        this.activeSpeechSumSq = 0;
        this.activeSpeechSampleCount = 0;
        this.silenceFrames = 0;
        this.callbacks?.onSpeechStateChange?.(false);
      }
      this.callbacks?.onLevel?.(0);
    } else if (this.lastAudioFrameAtMs > 0) {
      // Refresh frame clock when playback ends so TTS mute window doesn't look like a stalled worklet
      this.lastAudioFrameAtMs = Date.now();
    }
  }

  public getMicSensitivityProfile(): SileroSensitivityProfile {
    return getSileroSensitivityProfile(this.micSensitivity);
  }

  public setMicSensitivity(sensitivity?: VoiceMicSensitivity): void {
    const profile = getSileroSensitivityProfile(sensitivity);
    this.micSensitivity = profile.sensitivity;
    if (this.micGainNode && this.audioCtx) {
      this.micGainNode.gain.setTargetAtTime(
        profile.gain,
        this.audioCtx.currentTime,
        0.02,
      );
    }
  }

  public async start(
    sileroUrl: string,
    ortBaseUrl: string,
    callbacks: SileroVadCallbacks,
    options?: {
      micSensitivity?: VoiceMicSensitivity;
      deviceId?: string;
    },
  ): Promise<void> {
    if (this.running) return;
    const seq = ++this.startSeq;
      this.callbacks = callbacks;
      this.stage = callbacks.getWakeStage?.() || 'standby';
      this.micSensitivity = getSileroSensitivityProfile(
        options?.micSensitivity,
      ).sensitivity;

    let localStream: MediaStream | null = null;
    let localCtx: AudioContext | null = null;
    const abortLocal = async () => {
      if (localCtx) {
        try {
          localCtx.onstatechange = null;
          await localCtx.close();
        } catch {}
        localCtx = null;
      }
      if (localStream) {
        for (const track of localStream.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
        localStream = null;
      }
    };

    try {
      const normalizedOrt = ortBaseUrl.endsWith('/')
        ? ortBaseUrl
        : `${ortBaseUrl}/`;
      ort.env.wasm.wasmPaths = {
        mjs: `${normalizedOrt}ort-wasm-simd-threaded.mjs`,
        wasm: `${normalizedOrt}ort-wasm-simd-threaded.wasm`,
      };
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;

      if (!this.session || this.currentSileroUrl !== sileroUrl) {
        if (this.session) {
          try {
            await this.session.release();
          } catch {
            // ignore
          }
          this.session = null;
        }
        if (seq !== this.startSeq) return;
        callbacks.onStatus?.('Loading Silero neural VAD...');
        const resp = await fetch(sileroUrl);
        if (!resp.ok) {
          throw new Error(`Failed to fetch Silero VAD (${resp.status})`);
        }
        const modelBuf = await resp.arrayBuffer();
        if (seq !== this.startSeq) return;
        const createdSession = await ort.InferenceSession.create(modelBuf, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
        if (seq !== this.startSeq) {
          try {
            await createdSession.release();
          } catch {}
          return;
        }
        this.session = createdSession;
        this.currentSileroUrl = sileroUrl;
      }

      this.resetVadState();

      if (
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        throw new Error('Microphone capture API is unavailable.');
      }

      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: TARGET_SAMPLE_RATE,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(options?.deviceId ? { deviceId: { ideal: options.deviceId } } : {}),
        },
        video: false,
      });
      if (seq !== this.startSeq) {
        await abortLocal();
        return;
      }

      localCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
      localCtx.onstatechange = () => {
        const st = localCtx?.state as string | undefined;
        if (this.running && this.audioCtx === localCtx && (st === 'suspended' || st === 'interrupted')) {
          void localCtx?.resume().catch(() => {});
        }
      };
      if (localCtx.state === 'suspended') {
        // Bound resume wait so hidden/tray launches before user gesture never hang start()
        await Promise.race([
          localCtx.resume().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 1200)),
        ]);
      }
      if (seq !== this.startSeq) {
        await abortLocal();
        return;
      }

      this.mediaStream = localStream;
      this.audioCtx = localCtx;
      localStream = null;
      localCtx = null;
      this.trackMutedSinceMs = 0;
      this.lastAudioFrameAtMs = 0;

      this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);
      this.micGainNode = this.audioCtx.createGain();
      this.micGainNode.gain.value = getSileroSensitivityGain(
        this.micSensitivity,
      );

      this.sourceNode.connect(this.micGainNode);

      this.zeroGain = this.audioCtx.createGain();
      this.zeroGain.gain.value = 0;

      this.running = true;
      this.pendingSamples = new Float32Array(0);
      this.preRoll = [];
      this.activeFrames = [];
      this.activeSpeechFramesCount = 0;
      this.activeSpeechSumSq = 0;
      this.activeSpeechSampleCount = 0;
      this.isSpeaking = false;
      this.silenceFrames = 0;

      const inputRate = this.audioCtx.sampleRate || TARGET_SAMPLE_RATE;

      const handleChunk = (rawChunk: Float32Array) => {
        if (!this.running) return;
        const chunk16k = resampleLinear(rawChunk, inputRate, TARGET_SAMPLE_RATE);
        this.enqueueSamples(chunk16k);
      };

      let workletAttached = false;
      if (this.audioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
          this.workletBlobUrl = URL.createObjectURL(blob);
          await this.audioCtx.audioWorklet.addModule(this.workletBlobUrl);
          if (seq !== this.startSeq || !this.running || !this.audioCtx || this.audioCtx.state === 'closed') {
            return;
          }
          this.workletNode = new AudioWorkletNode(
            this.audioCtx,
            'lapwork-vad-processor',
          );
          this.workletNode.port.onmessage = (event: MessageEvent) => {
            if (event.data instanceof Float32Array) {
              handleChunk(event.data);
            }
          };
          this.micGainNode.connect(this.workletNode);
          this.workletNode.connect(this.zeroGain);
          workletAttached = true;
        } catch {
          if (this.workletBlobUrl) {
            try {
              URL.revokeObjectURL(this.workletBlobUrl);
            } catch {}
            this.workletBlobUrl = null;
          }
          if (this.workletNode) {
            try {
              this.workletNode.port.onmessage = null;
              this.workletNode.disconnect();
            } catch {}
            this.workletNode = null;
          }
        }
      }
      if (seq !== this.startSeq || !this.running || !this.audioCtx || this.audioCtx.state === 'closed') {
        return;
      }
      if (!workletAttached) {
        this.processorNode = this.audioCtx.createScriptProcessor(1024, 1, 1);
        this.processorNode.onaudioprocess = (ev: AudioProcessingEvent) => {
          handleChunk(new Float32Array(ev.inputBuffer.getChannelData(0)));
        };
        this.micGainNode.connect(this.processorNode);
        this.processorNode.connect(this.zeroGain);
      }

      this.zeroGain.connect(this.audioCtx.destination);
      callbacks.onStatus?.('Silero VAD active');
    } catch (err: any) {
      await abortLocal();
      if (seq !== this.startSeq) return;
      await this.stop();
      const message = err?.message || 'Failed to start microphone VAD.';
      callbacks.onError?.('VAD_START_ERROR', message);
      throw err;
    }
  }

  private disposeVadTensors(): void {
    try {
      this.vadState?.dispose?.();
    } catch {}
    this.vadState = null;
    try {
      this.srTensor?.dispose?.();
    } catch {}
    this.srTensor = null;
  }

  private resetVadState(): void {
    this.disposeVadTensors();
    this.vadState = new ort.Tensor(
      'float32',
      new Float32Array(2 * 1 * 128),
      [2, 1, 128],
    );
    this.srTensor = new ort.Tensor(
      'int64',
      BigInt64Array.from([BigInt(TARGET_SAMPLE_RATE)]),
      [1],
    );
  }

  private enqueueSamples(chunk16k: Float32Array): void {
    if (chunk16k.length === 0) return;
    this.lastAudioFrameAtMs = Date.now();

    if (this.playbackMuted) {
      const now = performance.now();
      if (now - this.lastLevelEmitMs >= 80) {
        this.lastLevelEmitMs = now;
        this.callbacks?.onLevel?.(0);
      }
      this.pendingSamples = new Float32Array(0);
      this.preRoll = [];
      return;
    }

    // Emit live mic meter level cleanly (~12Hz max)
    const now = performance.now();
    if (now - this.lastLevelEmitMs >= 80) {
      this.lastLevelEmitMs = now;
      let sumSq = 0;
      for (let i = 0; i < chunk16k.length; i++) {
        const s = chunk16k[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / chunk16k.length);
      const level = rmsToMeterPercent(rms);
      this.callbacks?.onLevel?.(level);
    }

    const completeFrames: Float32Array[] = [];
    if (this.pendingSamples.length === 0 && chunk16k.length === FRAME_SAMPLES) {
      completeFrames.push(chunk16k);
    } else {
      const merged = new Float32Array(
        this.pendingSamples.length + chunk16k.length,
      );
      merged.set(this.pendingSamples, 0);
      merged.set(chunk16k, this.pendingSamples.length);

      let offset = 0;
      while (offset + FRAME_SAMPLES <= merged.length) {
        completeFrames.push(
          new Float32Array(merged.subarray(offset, offset + FRAME_SAMPLES)),
        );
        offset += FRAME_SAMPLES;
      }
      this.pendingSamples =
        offset < merged.length ? new Float32Array(merged.subarray(offset)) : new Float32Array(0);
    }

    if (completeFrames.length === 0) return;

    // Strict single-flight busy-drop guard: never pile up ONNX inference calls on the main UI thread
    if (this.inferenceInFlight) {
      this.droppedBusyFrames += completeFrames.length;
      return;
    }

    const framesToRun =
      completeFrames.length > 2 ? completeFrames.slice(-2) : completeFrames;

    this.inferenceInFlight = true;
    const runPromise = (async () => {
      try {
        for (const frame of framesToRun) {
          if (!this.running) break;
          await this.processFrame(frame);
        }
      } catch {
        // swallow transient closed-session frame errors during shutdown
      } finally {
        this.inferenceInFlight = false;
        if (this.activeRunPromise === runPromise) {
          this.activeRunPromise = null;
        }
      }
    })();
    this.activeRunPromise = runPromise;
  }

  private async processFrame(frame: Float32Array): Promise<void> {
    if (!this.running || !this.session || !this.vadState || !this.srTensor) {
      return;
    }

    if (this.playbackMuted) {
      if (this.isSpeaking) {
        this.isSpeaking = false;
        this.activeFrames = [];
        this.activeSpeechFramesCount = 0;
        this.activeSpeechSumSq = 0;
        this.activeSpeechSampleCount = 0;
        this.silenceFrames = 0;
        this.callbacks?.onSpeechStateChange?.(false);
      }
      this.preRoll = [];
      return;
    }

    if (this.callbacks?.shouldSuppressInput?.()) {
      if (this.isSpeaking) {
        this.isSpeaking = false;
        this.activeFrames = [];
        this.activeSpeechFramesCount = 0;
        this.activeSpeechSumSq = 0;
        this.activeSpeechSampleCount = 0;
        this.silenceFrames = 0;
        this.callbacks?.onSpeechStateChange?.(false);
      }
      this.pushPreRoll(frame);
      return;
    }

    const inputTensor = new ort.Tensor(
      'float32',
      new Float32Array(frame),
      [1, FRAME_SAMPLES],
    );
    let outputs: Record<string, ort.Tensor | undefined> | null = null;
    let prob = 0;
    try {
      outputs = await this.session.run({
        input: inputTensor,
        state: this.vadState,
        sr: this.srTensor,
      });

      if (!this.running) return;

      if (outputs.stateN) {
        const prevState = this.vadState;
        this.vadState = outputs.stateN;
        if (prevState && prevState !== outputs.stateN) {
          try {
            prevState.dispose?.();
          } catch {}
        }
      }
      const probData = outputs.output?.data;
      prob = probData && probData.length > 0 ? Number(probData[0]) : 0;
    } finally {
      try {
        inputTensor.dispose?.();
      } catch {}
      if (outputs) {
        for (const [k, tensor] of Object.entries(outputs)) {
          if (tensor && tensor !== this.vadState && (k !== 'stateN' || !this.running)) {
            try {
              tensor.dispose?.();
            } catch {}
          }
        }
      }
    }

    if (!this.running) return;

    const accumulateSpeechEnergy = (samples: Float32Array) => {
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        this.activeSpeechSumSq += s * s;
      }
      this.activeSpeechSampleCount += samples.length;
      this.activeSpeechFramesCount += 1;
    };

    const profile = getSileroSensitivityProfile(this.micSensitivity);

    if (!this.isSpeaking) {
      this.pushPreRoll(frame);
      if (prob >= profile.onsetProb) {
        this.isSpeaking = true;
        this.silenceFrames = 0;
        this.activeSpeechFramesCount = 0;
        this.activeSpeechSumSq = 0;
        this.activeSpeechSampleCount = 0;
        // Accumulate RMS strictly over active VAD speech frames (not pre-roll silence)
        // while keeping full pre-roll frames in activeFrames so leading consonants aren't clipped.
        accumulateSpeechEnergy(frame);
        this.activeFrames = [...this.preRoll, new Float32Array(frame)];
        this.preRoll = [];
        this.callbacks?.onSpeechStateChange?.(true);
      }
      return;
    }

    this.activeFrames.push(new Float32Array(frame));
    if (prob < profile.releaseProb) {
      this.silenceFrames += 1;
    } else {
      this.silenceFrames = 0;
      accumulateSpeechEnergy(frame);
    }

    const stage = this.resolveCurrentStage();
    const maxFrames =
      stage === 'awake' ? MAX_AWAKE_FRAMES : MAX_STANDBY_FRAMES;
    const endSilenceFrames =
      stage === 'awake'
        ? AWAKE_END_SILENCE_FRAMES
        : STANDBY_END_SILENCE_FRAMES;

    if (
      this.silenceFrames >= endSilenceFrames ||
      this.activeFrames.length >= maxFrames
    ) {
      this.flushSegment();
    }
  }

  private pushPreRoll(frame: Float32Array): void {
    this.preRoll.push(new Float32Array(frame));
    if (this.preRoll.length > PRE_ROLL_FRAMES) {
      this.preRoll.shift();
    }
  }

  private flushSegment(): void {
    const frames = this.activeFrames;
    const silentTail = this.silenceFrames;
    const activeFramesCount = this.activeSpeechFramesCount;
    const activeSumSq = this.activeSpeechSumSq;
    const activeSampleCount = this.activeSpeechSampleCount;
    this.activeFrames = [];
    this.activeSpeechFramesCount = 0;
    this.activeSpeechSumSq = 0;
    this.activeSpeechSampleCount = 0;
    this.silenceFrames = 0;
    this.isSpeaking = false;
    this.callbacks?.onSpeechStateChange?.(false);

    const stage = this.resolveCurrentStage();
    const speechDurationMs = Math.round(
      ((activeFramesCount * FRAME_SAMPLES) / TARGET_SAMPLE_RATE) * 1000,
    );
    const speechRms =
      activeSampleCount > 0 ? Math.sqrt(activeSumSq / activeSampleCount) : 0;
    const speechRmsDb = 20 * Math.log10(Math.max(speechRms, 1e-6));

    // Count actual speech frames (excluding trailing silence margin, keeping small tail)
    const speechFrameCount = frames.length - Math.max(0, silentTail - 4);
    if (speechFrameCount < MIN_SPEECH_FRAMES) {
      this.callbacks?.onSegmentDropped?.({
        reason: 'too-short',
        speechDurationMs,
        speechRmsDb,
      });
      return;
    }

    const rawPcm = concatFrames(frames);
    const profile = getSileroSensitivityProfile(this.micSensitivity);
    const minDurationMs =
      stage === 'awake' ? AWAKE_MIN_DURATION_MS : STANDBY_MIN_DURATION_MS;
    if (
      shouldDiscardSpeechSegment(
        stage,
        { speechDurationMs, speechRmsDb },
        this.micSensitivity,
      )
    ) {
      const reason =
        !Number.isFinite(speechDurationMs) || speechDurationMs < minDurationMs
          ? 'too-short'
          : !Number.isFinite(speechRmsDb) ||
              speechRmsDb <
                (stage === 'awake'
                  ? profile.awakeMinRmsDb
                  : profile.standbyMinRmsDb)
            ? 'too-quiet'
            : 'too-short';
      this.callbacks?.onSegmentDropped?.({
        reason,
        speechDurationMs,
        speechRmsDb,
      });
      return;
    }

    const pcm16k = normalizeSpeechClip(rawPcm);
    const wavBytes = encodePcm16Wav(pcm16k, TARGET_SAMPLE_RATE);
    const wavBase64 = uint8ArrayToBase64(wavBytes);
    const durationMs = Math.round((pcm16k.length / TARGET_SAMPLE_RATE) * 1000);

    this.callbacks?.onSpeechSegment({
      pcm16k,
      wavBytes,
      wavBase64,
      durationMs,
      speechDurationMs,
      speechRmsDb,
    });
  }

  public async stop(releaseModelSession = false): Promise<void> {
    this.startSeq += 1;
    this.running = false;
    this.callbacks?.onSpeechStateChange?.(false);
    this.callbacks?.onLevel?.(0);

    if (this.activeRunPromise) {
      try {
        await this.activeRunPromise;
      } catch {
        // ignore
      }
      this.activeRunPromise = null;
    }
    this.inferenceInFlight = false;
    this.droppedBusyFrames = 0;
    this.disposeVadTensors();

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {}
      this.workletNode = null;
    }
    if (this.processorNode) {
      try {
        this.processorNode.onaudioprocess = null;
        this.processorNode.disconnect();
      } catch {}
      this.processorNode = null;
    }
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {}
      this.micGainNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }
    if (this.zeroGain) {
      try {
        this.zeroGain.disconnect();
      } catch {}
      this.zeroGain = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      try {
        this.audioCtx.onstatechange = null;
        await this.audioCtx.close();
      } catch {}
      this.audioCtx = null;
    }
    this.trackMutedSinceMs = 0;
    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {}
      this.workletBlobUrl = null;
    }

    this.pendingSamples = new Float32Array(0);
    this.preRoll = [];
    this.activeFrames = [];
    this.activeSpeechFramesCount = 0;
    this.activeSpeechSumSq = 0;
    this.activeSpeechSampleCount = 0;
    this.isSpeaking = false;
    this.playbackMuted = false;
    this.silenceFrames = 0;

    if (releaseModelSession && this.session) {
      try {
        await this.session.release();
      } catch {}
      this.session = null;
      this.currentSileroUrl = '';
    }
  }
}
