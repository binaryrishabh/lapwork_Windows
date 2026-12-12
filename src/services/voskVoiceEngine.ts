import type { KaldiRecognizer, Model } from 'vosk-browser';

export interface VoskStartOptions {
  modelUrl: string;
  deviceId?: string;
}

export interface VoskVoiceCallbacks {
  onStatus?: (
    status: 'starting' | 'listening' | 'off' | 'error',
    locale?: string,
  ) => void;
  onLevel?: (level: number) => void;
  onPartial?: (text: string) => void;
  onResult?: (text: string, confidence?: number) => void;
  onError?: (message: string) => void;
}

const WORKLET_PROCESSOR_CODE = `
class LapworkMicProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs && inputs[0];
    const channel = input && input[0];
    if (channel && channel.length > 0) {
      const copy = new Float32Array(channel);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor('lapwork-mic-processor', LapworkMicProcessor);
`;

const WORKLET_PROCESSOR_NAME = 'lapwork-mic-processor';

let cachedModelUrl: string | null = null;
let cachedModel: Model | null = null;
let modelLoadPromise: Promise<Model> | null = null;

function mapAudioErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied. Allow microphone access in Windows Settings and retry.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone found. Connect a microphone or check Settings -> Voice Control.';
  }
  if (name === 'OverconstrainedError') {
    return 'Selected microphone is unavailable. Switch to System Default in Settings -> Voice Control.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is in use by another app or failed to open.';
  }
  return msg || 'Failed to start offline speech engine.';
}

async function loadVoskModel(modelUrl: string): Promise<Model> {
  if (cachedModel && cachedModel.ready && cachedModelUrl === modelUrl) {
    return cachedModel;
  }

  if (modelLoadPromise && cachedModelUrl === modelUrl) {
    return modelLoadPromise;
  }

  if (cachedModel && cachedModelUrl !== modelUrl) {
    try {
      cachedModel.terminate();
    } catch {}
    cachedModel = null;
  }

  cachedModelUrl = modelUrl;

  modelLoadPromise = (async () => {
    const mod = await import('vosk-browser');
    const resolved =
      'Model' in mod
        ? mod
        : ((mod as unknown as { default?: typeof mod }).default ?? mod);
    const ModelCtor = resolved.Model;

    if (!ModelCtor) {
      throw new Error('Failed to load vosk-browser Model constructor.');
    }

    const model = new ModelCtor(modelUrl, -1);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          model.terminate();
        } catch {}
        reject(new Error('Timed out loading offline en-IN speech model.'));
      }, 60_000);

      model.on('load', (msg) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (msg && 'result' in msg && msg.result) {
          resolve();
        } else {
          try {
            model.terminate();
          } catch {}
          reject(new Error('Failed to initialize Vosk en-IN model.'));
        }
      });

      model.on('error', (msg) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          model.terminate();
        } catch {}
        const errText =
          msg && 'error' in msg && typeof msg.error === 'string'
            ? msg.error
            : 'Vosk worker failed to load speech model.';
        reject(new Error(errText));
      });
    });

    cachedModel = model;
    return model;
  })();

  try {
    return await modelLoadPromise;
  } catch (err) {
    if (cachedModelUrl === modelUrl) {
      cachedModelUrl = null;
      cachedModel = null;
    }
    throw err;
  } finally {
    modelLoadPromise = null;
  }
}

export function releaseCachedVoskModel(): void {
  if (cachedModel) {
    try {
      cachedModel.terminate();
    } catch {}
    cachedModel = null;
  }
  cachedModelUrl = null;
  modelLoadPromise = null;
}

class VoskVoiceEngine {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: AudioNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private workletBlobUrl: string | null = null;
  private recognizer: KaldiRecognizer | null = null;
  private active = false;
  private callbacks: VoskVoiceCallbacks | null = null;
  private lastLevelEmitMs = 0;

  isListening(): boolean {
    return this.active;
  }

  async start(
    options: VoskStartOptions,
    callbacks: VoskVoiceCallbacks,
  ): Promise<void> {
    await this.stop({ silentStatus: true });

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      const msg = 'Microphone API is unavailable in this environment.';
      callbacks.onError?.(msg);
      callbacks.onStatus?.('error');
      return;
    }

    this.callbacks = callbacks;
    callbacks.onStatus?.('starting', 'en-IN');

    try {
      const model = await loadVoskModel(options.modelUrl);

      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 16000,
      };
      if (options.deviceId && options.deviceId.trim()) {
        audioConstraints.deviceId = { exact: options.deviceId.trim() };
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: audioConstraints,
      });
      this.mediaStream = stream;

      const audioTracks = stream.getAudioTracks();
      for (const track of audioTracks) {
        track.addEventListener('ended', () => {
          if (!this.active) return;
          const cb = this.callbacks;
          void this.stop({ silentStatus: true }).then(() => {
            cb?.onError?.('Microphone disconnected or stopped.');
            cb?.onStatus?.('error');
          });
        });
      }

      let ctx: AudioContext;
      try {
        ctx = new AudioContext({ sampleRate: 16000 });
      } catch {
        ctx = new AudioContext();
      }
      this.audioContext = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const sampleRate = ctx.sampleRate || 16000;
      const recognizer = new model.KaldiRecognizer(sampleRate);
      recognizer.setWords(true);
      this.recognizer = recognizer;

      recognizer.on('partialresult', (msg) => {
        if (!this.active || !('result' in msg) || !msg.result) return;
        const partial =
          'partial' in msg.result && typeof msg.result.partial === 'string'
            ? msg.result.partial.trim()
            : '';
        if (partial) {
          this.callbacks?.onPartial?.(partial);
        }
      });

      recognizer.on('result', (msg) => {
        if (!this.active || !('result' in msg) || !msg.result) return;
        const text =
          'text' in msg.result && typeof msg.result.text === 'string'
            ? msg.result.text.trim()
            : '';
        if (!text) return;

        const words =
          'result' in msg.result && Array.isArray(msg.result.result)
            ? msg.result.result
            : undefined;
        const avgConf =
          words && words.length > 0
            ? words.reduce(
                (sum, w) => sum + (typeof w.conf === 'number' ? w.conf : 1),
                0,
              ) / words.length
            : undefined;
        this.callbacks?.onResult?.(text, avgConf);
      });

      recognizer.on('error', (msg) => {
        const errText =
          msg && 'error' in msg && typeof msg.error === 'string'
            ? msg.error
            : 'Speech recognizer error';
        this.callbacks?.onError?.(errText);
      });

      const source = ctx.createMediaStreamSource(stream);
      this.sourceNode = source;

      // Silent gain sink keeps Chromium audio graph pulling frames without speaker feedback
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      this.zeroGainNode = silentGain;

      const processChunk = (samples: Float32Array) => {
        if (!this.active || !this.recognizer) return;

        const now = Date.now();
        if (now - this.lastLevelEmitMs >= 95) {
          this.lastLevelEmitMs = now;
          let sumSq = 0;
          for (let i = 0; i < samples.length; i++) {
            const s = samples[i];
            sumSq += s * s;
          }
          const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
          const level = Math.min(100, Math.max(0, Math.round(rms * 320)));
          this.callbacks?.onLevel?.(level);
        }

        try {
          this.recognizer.acceptWaveformFloat(samples, sampleRate);
        } catch {
          // Ignore single chunk failure during teardown races
        }
      };

      let workletAttached = false;
      if (
        typeof AudioWorkletNode !== 'undefined' &&
        typeof ctx.audioWorklet?.addModule === 'function'
      ) {
        try {
          const blob = new Blob([WORKLET_PROCESSOR_CODE], {
            type: 'application/javascript',
          });
          const blobUrl = URL.createObjectURL(blob);
          this.workletBlobUrl = blobUrl;
          await ctx.audioWorklet.addModule(blobUrl);
          const workletNode = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME);
          workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
            if (ev.data instanceof Float32Array) {
              processChunk(ev.data);
            }
          };
          source.connect(workletNode);
          workletNode.connect(silentGain);
          silentGain.connect(ctx.destination);
          this.processorNode = workletNode;
          workletAttached = true;
        } catch {
          if (this.workletBlobUrl) {
            URL.revokeObjectURL(this.workletBlobUrl);
            this.workletBlobUrl = null;
          }
        }
      }

      if (!workletAttached) {
        const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        scriptNode.onaudioprocess = (ev) => {
          const channel = ev.inputBuffer.getChannelData(0);
          processChunk(new Float32Array(channel));
        };
        source.connect(scriptNode);
        scriptNode.connect(silentGain);
        silentGain.connect(ctx.destination);
        this.processorNode = scriptNode;
      }

      this.active = true;
      this.callbacks?.onStatus?.('listening', 'en-IN');
    } catch (err) {
      const msg = mapAudioErrorMessage(err);
      const cb = this.callbacks;
      await this.stop({ silentStatus: true });
      cb?.onError?.(msg);
      cb?.onStatus?.('error');
    }
  }

  async stop(options?: { silentStatus?: boolean }): Promise<void> {
    this.active = false;
    const cb = this.callbacks;

    if (this.processorNode) {
      try {
        if ('port' in this.processorNode) {
          (this.processorNode as AudioWorkletNode).port.onmessage = null;
        }
        if ('onaudioprocess' in this.processorNode) {
          (this.processorNode as ScriptProcessorNode).onaudioprocess = null;
        }
        this.processorNode.disconnect();
      } catch {}
      this.processorNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }

    if (this.zeroGainNode) {
      try {
        this.zeroGainNode.disconnect();
      } catch {}
      this.zeroGainNode = null;
    }

    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {}
      this.workletBlobUrl = null;
    }

    if (this.audioContext) {
      try {
        await this.audioContext.close();
      } catch {}
      this.audioContext = null;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.mediaStream = null;
    }

    if (this.recognizer) {
      try {
        this.recognizer.remove();
      } catch {}
      this.recognizer = null;
    }

    if (!options?.silentStatus) {
      cb?.onLevel?.(0);
      cb?.onStatus?.('off');
      this.callbacks = null;
    }
  }
}

const singletonVoskEngine = new VoskVoiceEngine();

export function getVoskVoiceEngine(): VoskVoiceEngine {
  return singletonVoskEngine;
}
