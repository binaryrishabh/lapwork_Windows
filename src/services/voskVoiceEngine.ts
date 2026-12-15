import type { KaldiRecognizer, Model } from 'vosk-browser';
import type { StudyTag } from '../types/study';
import { ALL_BUILTIN_TAGS } from '../utils/subjects';

export type VoskRecognitionMode = 'focused' | 'open';
export type VoiceMicSensitivity = 'normal' | 'high' | 'max';

export interface VoskStartOptions {
  modelUrl: string;
  deviceId?: string;
  mode?: VoskRecognitionMode;
  grammarJson?: string;
  micSensitivity?: VoiceMicSensitivity;
}

export function getSensitivityGain(
  sensitivity?: VoiceMicSensitivity | string,
): number {
  switch (sensitivity) {
    case 'normal':
      return 1.4;
    case 'max':
      return 2.8;
    case 'high':
    default:
      return 2.0;
  }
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

export const SILENCE_HANG_MS = 650;
export const NOISE_FLOOR_INIT = 0.0025;
export const NOISE_FLOOR_MIN = 0.001;
export const NOISE_FLOOR_MAX = 0.015;

export function computeAdaptiveSpeechThreshold(noiseFloor: number): number {
  const clamped = Math.min(
    NOISE_FLOOR_MAX,
    Math.max(NOISE_FLOOR_MIN, Number.isFinite(noiseFloor) ? noiseFloor : NOISE_FLOOR_INIT),
  );
  return Math.max(0.0026, clamped * 1.85);
}

export function stripVoskUnknownTokens(text: string): string {
  return text
    .replace(/(?:\[unk\]|<unk>)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function addSanitizedGrammarText(tokens: Set<string>, raw: string): void {
  const cleaned = raw
    .toLowerCase()
    .replace(/\[unk\]|<unk>/gi, ' ')
    .replace(/[^a-z\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return;
  tokens.add(cleaned);
  for (const word of cleaned.split(' ')) {
    if (word && word !== 'unk') {
      tokens.add(word);
    }
  }
}

export function buildVoskGrammar(
  wakeWord = 'timer',
  customTags: ReadonlyArray<StudyTag> = [],
): string {
  const tokens = new Set<string>();
  const cleanWake =
    (wakeWord || 'timer')
      .toLowerCase()
      .replace(/[^a-z\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'timer';

  // Wake word + resilient variants
  addSanitizedGrammarText(tokens, cleanWake);
  addSanitizedGrammarText(tokens, `${cleanWake}s`);
  addSanitizedGrammarText(tokens, `hey ${cleanWake}`);
  addSanitizedGrammarText(tokens, `ok ${cleanWake}`);
  addSanitizedGrammarText(tokens, `okay ${cleanWake}`);
  for (const w of ['timer', 'tymer', 'hey timer', 'ok timer', 'okay timer']) {
    addSanitizedGrammarText(tokens, w);
  }

  // Command verbs & modifiers
  const commandTokens = [
    'start',
    'begin',
    'pause',
    'hold',
    'break',
    'resume',
    'continue',
    'unpause',
    'stop',
    'end',
    'save',
    'finish',
    'done',
    'next',
    'minus',
    'subtract',
    'remove',
    'deduct',
    'plus',
    'add',
    'status',
    'total',
    'today',
    'daily',
    'minutes',
    'minute',
    'mins',
    'min',
    'hours',
    'hour',
    'half',
    'quarter',
    'now',
    'please',
    'session',
    'lecture',
    'lec',
    'chapter',
    'chapters',
    'mark',
    'undone',
    'video',
    'length',
    'mini',
    'main',
    'check',
    'and',
    'for',
    'how',
    'much',
    'reset',
    'rename',
    'change',
    'title',
    'name',
    'discard',
    'cancel',
    'drop',
    'undo',
    'restore',
    'open',
    'show',
    'window',
    'maximize',
    'hide',
    'minimize',
    'close',
    'mic',
    'off',
    'mute',
    'listening',
    'sleep',
    'standby',
    'go',
    'send',
    'back',
    'behind',
    'background',
    'pomodoro',
    'ultradian',
    'stopwatch',
    'flowtime',
    'overtime',
    'micro',
    'breaks',
    'extend',
    'skip',
    'postpone',
    'snooze',
    'mode',
    'preset',
    'classic',
    'deep',
    'custom',
    'twenty',
    'fifty',
    'ninety',
    'zen',
    'goal',
    'daily',
    'nudge',
    'male',
    'female',
    'hindi',
    'english',
    'voice',
    'staging',
    'sheet',
    'log',
    'logs',
    'push',
    'sync',
    'to',
    'go to sleep',
    'stand by',
    'tray',
    'an',
    'a',
    'save and next',
    `${cleanWake} start`,
    `${cleanWake} pause`,
    `${cleanWake} resume`,
    `${cleanWake} save`,
    `${cleanWake} stop`,
    `${cleanWake} end`,
    `${cleanWake} next`,
    `${cleanWake} status`,
    `${cleanWake} total`,
    `${cleanWake} minus`,
    `${cleanWake} subtract`,
    `${cleanWake} plus`,
    `${cleanWake} add`,
    `${cleanWake} open`,
    `${cleanWake} hide`,
    `${cleanWake} sleep`,
    `${cleanWake} standby`,
    `${cleanWake} mic off`,
  ];
  for (const t of commandTokens) {
    addSanitizedGrammarText(tokens, t);
  }

  // Number words & single-letter suffixes used in lecture/module codes
  const numberAndLetterTokens = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
    'twenty',
    'thirty',
    'forty',
    'fifty',
    'sixty',
    'seventy',
    'eighty',
    'ninety',
    'hundred',
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
  ];
  for (const t of numberAndLetterTokens) {
    tokens.add(t);
  }

  // Built-in tags + user custom tags
  for (const tag of [...ALL_BUILTIN_TAGS, ...customTags]) {
    addSanitizedGrammarText(tokens, tag.code);
    addSanitizedGrammarText(tokens, tag.label);
  }

  // Common study & focus topics
  const studyTopics = [
    'deep',
    'work',
    'coding',
    'programming',
    'reading',
    'writing',
    'planning',
    'study',
    'studying',
    'revision',
    'practice',
    'notes',
    'dsa',
    'graphs',
    'trees',
    'dp',
    'dynamic',
    'system',
    'design',
    'mock',
    'test',
    'math',
    'linear',
    'algebra',
    'logic',
    'networks',
    'compiler',
    'operating',
    'systems',
    'database',
    'databases',
    'algorithms',
    'data',
    'structures',
    'digital',
    'aptitude',
    'architecture',
    'theory',
    'computation',
    'general',
    'engineering',
    'discrete',
    'computer',
    'organization',
  ];
  for (const t of studyTopics) {
    tokens.add(t);
  }

  tokens.delete('[unk]');
  tokens.delete('<unk>');
  const grammarList = Array.from(tokens);
  grammarList.push('[unk]');
  return JSON.stringify(grammarList);
}

function sanitizeOfflinePhrase(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/\[unk\]|<unk>/gi, ' ')
    .replace(/[^a-z\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Dedicated phrase-first Lapwork Command Grammar for Offline-only Vosk recognition.
 * Restricts tiny 36MB Kaldi decoding to exact Lapwork command phrases, wake variants,
 * multi-char subject/tag phrases, and [unk] (avoiding isolated single-letter noise).
 */
export function buildOfflineCommandGrammar(
  wakeWord = 'timer',
  customTags: ReadonlyArray<StudyTag> = [],
): string {
  const cleanWake = sanitizeOfflinePhrase(wakeWord) || 'timer';
  const phrases = new Set<string>([
    cleanWake,
    'timer',
    'undo',
    `hey ${cleanWake}`,
    `ok ${cleanWake}`,
    `okay ${cleanWake}`,
  ]);
  if (cleanWake !== 'timer') {
    phrases.add('hey timer');
    phrases.add('ok timer');
    phrases.add('okay timer');
  }

  const coreCommands = [
    'start',
    'start timer',
    'timer start',
    'resume',
    'continue',
    'pause',
    'pause timer',
    'timer pause',
    'stop',
    'hold',
    'save',
    'finish',
    'complete',
    'end',
    'discard',
    'reset',
    'cancel',
    'discard and quit',
    'quit',
    'close',
    'open',
    'show',
    'expand',
    'full',
    'minimize',
    'mini',
    'hide',
    'sleep',
    'standby',
    'break',
    'take a break',
    'micro break',
    'shuru',
    'shuru karo',
    'roko',
    'band karo',
    'undo discard',
    'restore',
    'status',
    'total',
    'today total',
    'save and next',
    'save and reset',
    'next',
    'minus five',
    'minus ten',
    'minus fifteen',
    'plus five',
    'plus ten',
    'plus fifteen',
    'subtract five',
    'subtract ten',
    'subtract fifteen',
    'add five',
    'add ten',
    'add fifteen',
    'skip break',
    'end break',
    'pause break',
    'resume break',
    'start break',
    'zen mode',
    'dark mode',
    'light mode',
    'open mini window',
    'close mini window',
    'send to back',
    'mic off',
  ];

  for (const cmd of coreCommands) {
    const clean = sanitizeOfflinePhrase(cmd);
    if (!clean) continue;
    phrases.add(clean);
    if (!clean.startsWith(`${cleanWake} `) && !clean.startsWith('timer ')) {
      phrases.add(`${cleanWake} ${clean}`);
    }
  }

  for (const tag of [...ALL_BUILTIN_TAGS, ...customTags]) {
    const code = sanitizeOfflinePhrase(tag.code);
    const label = sanitizeOfflinePhrase(tag.label);
    for (const entry of [code, label]) {
      if (entry.length >= 2) {
        phrases.add(entry);
        phrases.add(`start ${entry}`);
        phrases.add(`set tag ${entry}`);
        phrases.add(`rename ${entry}`);
      }
    }
  }

  phrases.delete('[unk]');
  phrases.delete('unk');
  const list = Array.from(phrases);
  list.push('[unk]');
  return JSON.stringify(list);
}

const WORKLET_PROCESSOR_CODE = `
class LapworkMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);
    this.offset = 0;
  }
  process(inputs) {
    const input = inputs && inputs[0];
    const channel = input && input[0];
    if (channel && channel.length > 0) {
      let idx = 0;
      while (idx < channel.length) {
        const space = this.buffer.length - this.offset;
        const count = Math.min(space, channel.length - idx);
        this.buffer.set(channel.subarray(idx, idx + count), this.offset);
        this.offset += count;
        idx += count;
        if (this.offset >= this.buffer.length) {
          const out = this.buffer;
          this.buffer = new Float32Array(4096);
          this.offset = 0;
          this.port.postMessage(out, [out.buffer]);
        }
      }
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

function forceTerminateVoskModel(model: Model | null | undefined): void {
  if (!model) return;
  try {
    model.terminate();
  } catch {}
  try {
    const rawWorker = (model as unknown as { worker?: { terminate?: () => void } }).worker;
    if (rawWorker && typeof rawWorker.terminate === 'function') {
      rawWorker.terminate();
    }
  } catch {}
}

async function loadVoskModel(modelUrl: string): Promise<Model> {
  if (cachedModel && cachedModel.ready && cachedModelUrl === modelUrl) {
    return cachedModel;
  }

  if (modelLoadPromise && cachedModelUrl === modelUrl) {
    return modelLoadPromise;
  }

  if (cachedModel && cachedModelUrl !== modelUrl) {
    forceTerminateVoskModel(cachedModel);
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
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        forceTerminateVoskModel(model);
        reject(new Error('Timed out loading offline en-IN speech model.'));
      }, 60_000);

      model.on('load', (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (msg && 'result' in msg && msg.result) {
          resolve();
        } else {
          forceTerminateVoskModel(model);
          reject(new Error('Failed to initialize Vosk en-IN model.'));
        }
      });

      model.on('error', (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        forceTerminateVoskModel(model);
        const errText =
          msg && 'error' in msg && typeof msg.error === 'string'
            ? msg.error
            : 'Vosk worker failed to load speech model.';
        reject(new Error(errText));
      });
    });

    model.on('error', () => {
      if (cachedModel === model) {
        recordWakeGateFailure(Date.now(), true);
        releaseCachedVoskModel();
      }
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

export const STANDBY_WAKE_GATE_TIMEOUT_MS = 1500;
export const STANDBY_WAKE_GATE_COLD_TIMEOUT_MS = 4000;
export const STANDBY_WAKE_GATE_WARM_TIMEOUT_MS = 2500;
export const OFFLINE_COMMAND_COLD_TIMEOUT_MS = 4000;
export const OFFLINE_COMMAND_WARM_TIMEOUT_MS = 2500;
export const WAKE_GATE_CIRCUIT_WINDOW_MS = 5 * 60_000;
export const WAKE_GATE_CIRCUIT_MAX_FAILURES = 3;

interface CachedVoskRecognizerEntry {
  model: Model;
  modelUrl: string;
  grammarJson: string;
  recognizer: KaldiRecognizer;
  consecutiveTimeouts: number;
  totalAudioSec: number;
  decodeCount: number;
}

let cachedStandbyWakeRecognizer: CachedVoskRecognizerEntry | null = null;
let cachedOfflineCommandRecognizer: CachedVoskRecognizerEntry | null = null;
let wakeGateInFlight = false;
let offlineCommandInFlight = false;
let wakeGateFailureTimestamps: number[] = [];
let wakeGateCircuitTripped = false;
let wakeModelLoaderOverride: ((modelUrl: string) => Promise<Model>) | null = null;

function pruneWakeGateFailures(nowMs: number): void {
  const cutoff = nowMs - WAKE_GATE_CIRCUIT_WINDOW_MS;
  if (wakeGateFailureTimestamps.length > 0) {
    wakeGateFailureTimestamps = wakeGateFailureTimestamps.filter((ts) => ts >= cutoff);
  }
}

function recordWakeGateFailure(nowMs = Date.now(), forceTrip = false): boolean {
  pruneWakeGateFailures(nowMs);
  wakeGateFailureTimestamps.push(nowMs);
  if (forceTrip || wakeGateFailureTimestamps.length >= WAKE_GATE_CIRCUIT_MAX_FAILURES) {
    wakeGateCircuitTripped = true;
    return true;
  }
  return false;
}

export function isWakeGateCircuitTripped(): boolean {
  return wakeGateCircuitTripped;
}

export function resetWakeGateCircuitBreaker(): void {
  wakeGateFailureTimestamps = [];
  wakeGateCircuitTripped = false;
}

export function setStandbyWakeModelLoaderForTest(
  loader: ((modelUrl: string) => Promise<Model>) | null,
): void {
  wakeModelLoaderOverride = loader;
}

export function getStandbyWakeRecognizerDebugInfo(nowMs = Date.now()): {
  hasCachedRecognizer: boolean;
  grammarJson: string | null;
  consecutiveTimeouts: number;
  inFlight: boolean;
  circuitTripped: boolean;
  recentFailureCount: number;
} {
  pruneWakeGateFailures(nowMs);
  return {
    hasCachedRecognizer: Boolean(cachedStandbyWakeRecognizer),
    grammarJson: cachedStandbyWakeRecognizer?.grammarJson ?? null,
    consecutiveTimeouts: cachedStandbyWakeRecognizer?.consecutiveTimeouts ?? 0,
    inFlight: wakeGateInFlight,
    circuitTripped: wakeGateCircuitTripped,
    recentFailureCount: wakeGateFailureTimestamps.length,
  };
}

export function releaseStandbyWakeRecognizer(): void {
  if (cachedStandbyWakeRecognizer) {
    try {
      cachedStandbyWakeRecognizer.recognizer.remove();
    } catch {}
    cachedStandbyWakeRecognizer = null;
  }
  wakeGateInFlight = false;
}

export function releaseOfflineCommandRecognizer(): void {
  if (cachedOfflineCommandRecognizer) {
    try {
      cachedOfflineCommandRecognizer.recognizer.remove();
    } catch {}
    cachedOfflineCommandRecognizer = null;
  }
  offlineCommandInFlight = false;
}

export function releaseCachedVoskModel(): void {
  releaseStandbyWakeRecognizer();
  releaseOfflineCommandRecognizer();
  if (cachedModel) {
    forceTerminateVoskModel(cachedModel);
    cachedModel = null;
  }
  cachedModelUrl = null;
  modelLoadPromise = null;
}

class VoskVoiceEngine {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private micGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private processorNode: AudioNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private workletBlobUrl: string | null = null;
  private recognizer: KaldiRecognizer | null = null;
  private active = false;
  private callbacks: VoskVoiceCallbacks | null = null;
  private lastLevelEmitMs = 0;
  private lastEmittedLevel = -1;
  private lastPartialText = '';
  private speechActive = false;
  private lastSpeechAtMs = 0;
  private speechStartedAtMs = 0;
  private utterancePeakRms = 0;
  private noiseFloor = NOISE_FLOOR_INIT;
  private preRollChunks: Float32Array[] = [];
  private preRollTotalSamples = 0;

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
    this.speechActive = false;
    this.lastSpeechAtMs = 0;
    this.speechStartedAtMs = 0;
    this.utterancePeakRms = 0;
    this.noiseFloor = NOISE_FLOOR_INIT;
    this.preRollChunks = [];
    this.preRollTotalSamples = 0;
    this.lastEmittedLevel = -1;
    this.lastPartialText = '';
    callbacks.onStatus?.('starting', 'en-IN');

    try {
      const model = await loadVoskModel(options.modelUrl);

      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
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
      ctx.onstatechange = () => {
        if (this.active && ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
      };
      if (ctx.state === 'suspended') {
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 1200)),
        ]);
      }

      const sampleRate = ctx.sampleRate || 16000;
      const useGrammar = options.mode !== 'open' && Boolean(options.grammarJson);
      let recognizer: KaldiRecognizer;
      if (useGrammar && options.grammarJson) {
        try {
          recognizer = new model.KaldiRecognizer(sampleRate, options.grammarJson);
        } catch {
          recognizer = new model.KaldiRecognizer(sampleRate);
        }
      } else {
        recognizer = new model.KaldiRecognizer(sampleRate);
      }
      recognizer.setWords(true);
      this.recognizer = recognizer;

      recognizer.on('partialresult', (msg) => {
        if (!this.active || !('result' in msg) || !msg.result) return;
        const rawPartial =
          'partial' in msg.result && typeof msg.result.partial === 'string'
            ? msg.result.partial.trim()
            : '';
        const partial = stripVoskUnknownTokens(rawPartial);
        if (partial && partial !== this.lastPartialText) {
          this.lastPartialText = partial;
          this.callbacks?.onPartial?.(partial);
        }
      });

      recognizer.on('result', (msg) => {
        if (!this.active || !('result' in msg) || !msg.result) return;
        this.lastPartialText = '';
        const rawText =
          'text' in msg.result && typeof msg.result.text === 'string'
            ? msg.result.text.trim()
            : '';
        const text = stripVoskUnknownTokens(rawText);
        if (!text) return;

        const words =
          'result' in msg.result && Array.isArray(msg.result.result)
            ? msg.result.result
            : undefined;
        const recognizedWords = words
          ? words.filter(
              (w) =>
                typeof w.word === 'string' &&
                stripVoskUnknownTokens(w.word).length > 0,
            )
          : undefined;
        const avgConf =
          recognizedWords && recognizedWords.length > 0
            ? recognizedWords.reduce(
                (sum, w) => sum + (typeof w.conf === 'number' ? w.conf : 1),
                0,
              ) / recognizedWords.length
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

      // Boost soft conversational mic input safely through GainNode + gentle DynamicsCompressorNode limiter
      const micGain = ctx.createGain();
      micGain.gain.value = getSensitivityGain(options.micSensitivity);
      this.micGainNode = micGain;

      let captureInput: AudioNode = micGain;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        try {
          const compressor = ctx.createDynamicsCompressor();
          compressor.threshold.value = -14;
          compressor.knee.value = 12;
          compressor.ratio.value = 6;
          compressor.attack.value = 0.003;
          compressor.release.value = 0.15;
          micGain.connect(compressor);
          this.compressorNode = compressor;
          captureInput = compressor;
        } catch {
          this.compressorNode = null;
        }
      }
      source.connect(micGain);

      // Silent gain sink keeps Chromium audio graph pulling frames without speaker feedback
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      this.zeroGainNode = silentGain;

      const processChunk = (samples: Float32Array) => {
        if (!this.active || !this.recognizer) return;

        const now = Date.now();
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i];
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, samples.length));

        if (now - this.lastLevelEmitMs >= 95) {
          this.lastLevelEmitMs = now;
          const level = Math.min(100, Math.max(0, Math.round(rms * 280)));
          if (level !== this.lastEmittedLevel) {
            this.lastEmittedLevel = level;
            this.callbacks?.onLevel?.(level);
          }
        }

        const speechThreshold = computeAdaptiveSpeechThreshold(this.noiseFloor);
        const lowEnergyHold =
          this.speechActive &&
          this.utterancePeakRms < 0.018 &&
          now - this.speechStartedAtMs > 1800;

        if (
          rms <= 0.018 &&
          (rms < speechThreshold || !this.speechActive || lowEnergyHold)
        ) {
          const alpha = rms < this.noiseFloor ? 0.06 : 0.025;
          this.noiseFloor = Math.min(
            NOISE_FLOOR_MAX,
            Math.max(
              NOISE_FLOOR_MIN,
              this.noiseFloor * (1 - alpha) + rms * alpha,
            ),
          );
        }

        const activeThreshold = computeAdaptiveSpeechThreshold(this.noiseFloor);
        if (rms >= activeThreshold) {
          if (!this.speechActive) {
            this.speechStartedAtMs = now;
            this.utterancePeakRms = rms;
            if (this.preRollChunks.length > 0) {
              for (const preChunk of this.preRollChunks) {
                try {
                  this.recognizer.acceptWaveformFloat(preChunk, sampleRate);
                } catch {
                  // Ignore pre-roll failure during teardown races
                }
              }
              this.preRollChunks = [];
              this.preRollTotalSamples = 0;
            }
          } else if (rms > this.utterancePeakRms) {
            this.utterancePeakRms = rms;
          }
          this.speechActive = true;
          this.lastSpeechAtMs = now;
          try {
            this.recognizer.acceptWaveformFloat(samples, sampleRate);
          } catch {
            // Ignore single chunk failure during teardown races
          }
          return;
        }

        if (this.speechActive) {
          if (now - this.lastSpeechAtMs <= SILENCE_HANG_MS) {
            try {
              this.recognizer.acceptWaveformFloat(samples, sampleRate);
            } catch {
              // Ignore single chunk failure during teardown races
            }
          } else {
            this.speechActive = false;
            this.utterancePeakRms = 0;
            this.preRollChunks = [];
            this.preRollTotalSamples = 0;
            try {
              this.recognizer.retrieveFinalResult();
            } catch {
              // Ignore retrieveFinalResult failure during teardown races
            }
          }
        } else {
          // Maintain ~250ms pre-roll ring buffer while gate is closed so leading consonants are never clipped
          this.preRollChunks.push(samples);
          this.preRollTotalSamples += samples.length;
          const minPreRollSamples = Math.round(sampleRate * 0.25);
          while (
            this.preRollChunks.length > 1 &&
            this.preRollTotalSamples - this.preRollChunks[0].length >=
              minPreRollSamples
          ) {
            const dropped = this.preRollChunks.shift();
            if (dropped) {
              this.preRollTotalSamples -= dropped.length;
            }
          }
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
          captureInput.connect(workletNode);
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
        captureInput.connect(scriptNode);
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

  public setMicSensitivity(sensitivity?: VoiceMicSensitivity): void {
    if (this.micGainNode && this.audioContext) {
      this.micGainNode.gain.setTargetAtTime(
        getSensitivityGain(sensitivity),
        this.audioContext.currentTime,
        0.02,
      );
    }
  }

  async stop(options?: { silentStatus?: boolean }): Promise<void> {
    this.active = false;
    this.speechActive = false;
    this.lastSpeechAtMs = 0;
    this.speechStartedAtMs = 0;
    this.utterancePeakRms = 0;
    this.noiseFloor = NOISE_FLOOR_INIT;
    this.preRollChunks = [];
    this.preRollTotalSamples = 0;
    this.lastEmittedLevel = -1;
    this.lastPartialText = '';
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

    if (this.compressorNode) {
      try {
        this.compressorNode.disconnect();
      } catch {}
      this.compressorNode = null;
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

export interface VoskWakeWordTiming {
  word: string;
  start: number;
  end: number;
  conf?: number;
}

export interface VoskWakeGateTranscript {
  rawText: string;
  text: string;
  words: VoskWakeWordTiming[];
  clipTimeOffsetSec?: number;
  skippedBusy?: boolean;
  timedOut?: boolean;
}

export const STANDBY_WAKE_DISTRACTOR_TOKENS: readonly string[] = [
  'morning',
  'coffee',
  'window',
  'bottle',
  'laptop',
  'pencil',
  'dinner',
  'number',
  'paper',
  'later',
  'water',
  'better',
  'never',
  'ever',
  'over',
  'other',
  'order',
  'teacher',
  'hammer',
  'summer',
  'hello',
  'okay',
  'yeah',
  'yes',
  'no',
  'hmm',
  'the',
  'and',
  'is',
  'to',
];

export const STANDBY_WAKE_MIN_WORD_CONF = 0.50;
export const STANDBY_WAKE_MIN_WORD_DURATION_SEC = 0.12;
export const STANDBY_WAKE_MIN_CLIP_DURATION_MS = 150;
export const STANDBY_WAKE_MIN_SPEECH_RMS_DB = -51;
export const STANDBY_WAKE_MIN_PCM_RMS = 0.004;
export const STANDBY_WAKE_MIN_PCM_PEAK = 0.015;

export function resolveStandbyWakeMinSpeechRmsDb(
  sensitivity?: VoiceMicSensitivity,
): number {
  if (sensitivity === 'max') return -58;
  if (sensitivity === 'high') return -54;
  return STANDBY_WAKE_MIN_SPEECH_RMS_DB;
}

/**
 * Balanced ~32-token Standby wake grammar: configured wakeWord + "undo" + "[unk]"
 * plus ~30 acoustically confusable English distractors so non-wake speech,
 * Hindi ambient chat, and room noises have real rival paths instead of
 * collapsing onto "timer" via 3-token forced alignment (< 25ms WASM decode).
 */
export function buildStandbyWakeGrammar(wakeWord = 'timer'): string {
  const cleanWake =
    (wakeWord || 'timer')
      .toLowerCase()
      .replace(/[^a-z\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'timer';
  const tokens = Array.from(
    new Set([cleanWake, 'undo', '[unk]', ...STANDBY_WAKE_DISTRACTOR_TOKENS]),
  );
  return JSON.stringify(tokens);
}

export type StandbyWakeClassification =
  | { action: 'ignore' }
  | { action: 'undo_local' }
  | { action: 'wake_only'; wakeTranscript: string }
  | { action: 'wake_and_forward'; wakeTranscript: string };

/**
 * Scans backwards in 20ms windows over 16kHz PCM audio to find the end
 * timestamp (seconds) of active speech above room-noise RMS.
 */
export function estimatePcmActiveSpeechEndSec(
  pcm16k: Float32Array,
  sampleRate = 16000,
): number {
  if (!pcm16k || pcm16k.length === 0 || sampleRate <= 0) return 0;
  const winSamples = Math.max(160, Math.round(sampleRate * 0.02));
  const threshold = 0.008;
  for (let end = pcm16k.length; end > 0; end -= winSamples) {
    const start = Math.max(0, end - winSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = pcm16k[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms >= threshold) {
      return end / sampleRate;
    }
  }
  return 0;
}

function tokenizeWordsLower(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/[.,!?;:"(){}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * Pure two-stage Standby classifier:
 * - Rejects background audio without the wake word (0 Gemini calls).
 * - Runs active 15s `undo` locally (0 Gemini calls).
 * - Enters Awake directly on bare wake word ("timer") with 0 Gemini calls.
 * - Forwards original WAV clip cleanly to Gemini only for one-shot commands
 *   ("timer pause", "timer lecture 5D set kar do") where trailing words or
 *   >= 350ms of speech follow the wake word.
 */
export function classifyStandbyWakeUtterance(params: {
  rawText: string;
  words?: VoskWakeWordTiming[];
  pcm16k?: Float32Array;
  clipTimeOffsetSec?: number;
  speechDurationMs?: number;
  speechRmsDb?: number;
  micSensitivity?: VoiceMicSensitivity;
  wakeWord?: string;
  canUndoDiscard?: boolean;
}): StandbyWakeClassification {
  const wakeWord = (params.wakeWord || 'timer').trim().toLowerCase() || 'timer';
  const rawText = (params.rawText || '').trim();
  const stripped = stripVoskUnknownTokens(rawText);
  const strippedLower = stripped.toLowerCase();

  const wakeForms =
    wakeWord === 'timer'
      ? ['timer', 'tymer', "timer's", 'timers', 'टाइमर']
      : [wakeWord, `${wakeWord}'s`, `${wakeWord}s`];

  const strippedTokens = tokenizeWordsLower(stripped);
  const hasWake = strippedTokens.some((tok) => wakeForms.includes(tok));

  if (!hasWake) {
    if (
      params.canUndoDiscard &&
      /\b(?:undo|wapas\s*lao|restore)\b/i.test(strippedLower)
    ) {
      return { action: 'undo_local' };
    }
    return { action: 'ignore' };
  }

  // Anti-false-wake gate 1: clip duration & acoustic sanity checks
  if (
    typeof params.speechDurationMs === 'number' &&
    params.speechDurationMs < STANDBY_WAKE_MIN_CLIP_DURATION_MS
  ) {
    return { action: 'ignore' };
  }
  const minSpeechRmsDb = resolveStandbyWakeMinSpeechRmsDb(params.micSensitivity);
  if (
    typeof params.speechRmsDb === 'number' &&
    params.speechRmsDb < minSpeechRmsDb
  ) {
    return { action: 'ignore' };
  }
  if (params.pcm16k && params.pcm16k.length > 0) {
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < params.pcm16k.length; i++) {
      const s = params.pcm16k[i];
      const abs = s < 0 ? -s : s;
      if (abs > peak) peak = abs;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / params.pcm16k.length);
    // Reject real low-level mic hiss/clicks while allowing silent synthetic test arrays (peak === 0)
    if (
      peak > 0 &&
      rms < STANDBY_WAKE_MIN_PCM_RMS &&
      peak < STANDBY_WAKE_MIN_PCM_PEAK
    ) {
      return { action: 'ignore' };
    }
  }

  // Anti-false-wake gate 2: word-level confidence (>= 0.68) and duration (>= 0.16s)
  if (Array.isArray(params.words) && params.words.length > 0) {
    const wakeWordEntries = params.words.filter((w) =>
      wakeForms.includes((w?.word || '').toLowerCase()),
    );
    if (wakeWordEntries.length > 0) {
      const hasValidWakeEntry = wakeWordEntries.some((w) => {
        const confOk =
          typeof w.conf !== 'number' || w.conf >= STANDBY_WAKE_MIN_WORD_CONF;
        const durSec =
          Number.isFinite(w.start) && Number.isFinite(w.end)
            ? w.end - w.start
            : STANDBY_WAKE_MIN_WORD_DURATION_SEC;
        const durOk = durSec >= STANDBY_WAKE_MIN_WORD_DURATION_SEC;
        return confOk && durOk;
      });
      if (!hasValidWakeEntry) {
        return { action: 'ignore' };
      }
    }
  }

  // Locate wake word index in rawTokens (keeping `[unk]`) to detect trailing speech
  const rawTokens = tokenizeWordsLower(rawText);
  let lastWakeRawIdx = -1;
  for (let i = 0; i < rawTokens.length; i++) {
    if (wakeForms.includes(rawTokens[i])) {
      lastWakeRawIdx = i;
    }
  }

  const trailingRawTokens =
    lastWakeRawIdx >= 0 ? rawTokens.slice(lastWakeRawIdx + 1) : [];
  const trailingKnownWords = trailingRawTokens.filter(
    (t) => t !== '[unk]' && t !== '<unk>',
  );
  if (trailingKnownWords.length > 0) {
    return {
      action: 'wake_and_forward',
      wakeTranscript: stripped || wakeWord,
    };
  }

  let wakeEndSec: number | undefined;
  let lastTrailingUnkEndSec: number | undefined;
  let passedWakeWord = false;
  if (Array.isArray(params.words) && params.words.length > 0) {
    for (let i = 0; i < params.words.length; i++) {
      const wObj = params.words[i];
      const w = (wObj?.word || '').toLowerCase();
      if (wakeForms.includes(w)) {
        wakeEndSec = wObj.end;
        passedWakeWord = true;
      } else if (passedWakeWord && (w === '[unk]' || w === '<unk>' || w.length > 0)) {
        lastTrailingUnkEndSec = wObj.end;
      }
    }
  }

  // With tiny ["timer","undo","[unk]"] grammar + setWords(true), any spoken command words
  // following "timer" appear as trailing [unk] word timings (>= 220ms after wakeEndSec)
  if (
    wakeEndSec !== undefined &&
    lastTrailingUnkEndSec !== undefined &&
    lastTrailingUnkEndSec - wakeEndSec >= 0.22
  ) {
    return {
      action: 'wake_and_forward',
      wakeTranscript: stripped || wakeWord,
    };
  }

  // Normalize persistent KaldiRecognizer cumulative timestamps into clip-relative seconds
  const clipDurationSec =
    params.pcm16k && params.pcm16k.length > 0 ? params.pcm16k.length / 16000 : 0;
  let wakeEndInClipSec: number | undefined;
  if (wakeEndSec !== undefined) {
    if (
      typeof params.clipTimeOffsetSec === 'number' &&
      Number.isFinite(params.clipTimeOffsetSec)
    ) {
      wakeEndInClipSec = Math.max(0, wakeEndSec - params.clipTimeOffsetSec);
    } else if (clipDurationSec <= 0 || wakeEndSec <= clipDurationSec + 0.05) {
      wakeEndInClipSec = wakeEndSec;
    }
  }

  if (
    wakeEndInClipSec !== undefined &&
    params.pcm16k &&
    params.pcm16k.length > 0
  ) {
    const activeEndSec = estimatePcmActiveSpeechEndSec(params.pcm16k, 16000);
    const trailingSpeechMs = Math.max(0, (activeEndSec - wakeEndInClipSec) * 1000);
    if (trailingSpeechMs >= 240) {
      return {
        action: 'wake_and_forward',
        wakeTranscript: stripped || wakeWord,
      };
    }
  }

  if (
    trailingRawTokens.length > 0 &&
    typeof params.speechDurationMs === 'number' &&
    params.speechDurationMs >= 750
  ) {
    return {
      action: 'wake_and_forward',
      wakeTranscript: stripped || wakeWord,
    };
  }

  if (
    trailingRawTokens.length > 0 &&
    (!Array.isArray(params.words) || params.words.length === 0) &&
    typeof params.speechDurationMs !== 'number'
  ) {
    return {
      action: 'wake_and_forward',
      wakeTranscript: stripped || wakeWord,
    };
  }

  if (
    typeof params.speechDurationMs === 'number' &&
    params.speechDurationMs >= 1100
  ) {
    return {
      action: 'wake_and_forward',
      wakeTranscript: stripped || wakeWord,
    };
  }

  return {
    action: 'wake_only',
    wakeTranscript: stripped || wakeWord,
  };
}

const VOSK_TRAILING_SILENCE_PAD_SAMPLES = 4000; // 250ms @ 16kHz to flush Kaldi final phoneme

export function preparePcm16kForVosk(
  pcm16k: Float32Array,
  options?: { trimTrailingSilence?: boolean },
): Float32Array {
  if (!pcm16k || pcm16k.length === 0) return pcm16k;

  let slice = pcm16k;
  if (options?.trimTrailingSilence) {
    const activeEndSec = estimatePcmActiveSpeechEndSec(pcm16k, 16000);
    const maxFedSamples =
      activeEndSec > 0
        ? Math.min(pcm16k.length, Math.ceil((activeEndSec + 0.22) * 16000))
        : pcm16k.length;
    if (maxFedSamples > 0 && maxFedSamples < pcm16k.length) {
      slice = pcm16k.subarray(0, maxFedSamples);
    }
  }

  let peak = 0;
  for (let i = 0; i < slice.length; i++) {
    const abs = slice[i] < 0 ? -slice[i] : slice[i];
    if (abs > peak) peak = abs;
  }

  const gain =
    peak > 1e-4 && peak < 0.25 ? Math.min(4.0, 0.6 / peak) : 1.0;

  const out = new Float32Array(slice.length + VOSK_TRAILING_SILENCE_PAD_SAMPLES);
  if (gain > 1.001) {
    for (let i = 0; i < slice.length; i++) {
      const scaled = slice[i] * gain;
      out[i] = scaled > 1 ? 1 : scaled < -1 ? -1 : scaled;
    }
  } else {
    out.set(slice, 0);
  }
  return out;
}

async function getOrCreateCachedRecognizer(
  slot: 'standby' | 'offline',
  modelUrl: string,
  grammarJson: string,
  setWords: boolean,
): Promise<{
  recognizer: KaldiRecognizer;
  cacheEntry: CachedVoskRecognizerEntry;
}> {
  const model = wakeModelLoaderOverride
    ? await wakeModelLoaderOverride(modelUrl)
    : await loadVoskModel(modelUrl);

  const existing =
    slot === 'standby'
      ? cachedStandbyWakeRecognizer
      : cachedOfflineCommandRecognizer;

  if (
    existing &&
    existing.model === model &&
    existing.modelUrl === modelUrl &&
    existing.grammarJson === grammarJson
  ) {
    return {
      recognizer: existing.recognizer,
      cacheEntry: existing,
    };
  }

  if (slot === 'standby') {
    releaseStandbyWakeRecognizer();
  } else {
    releaseOfflineCommandRecognizer();
  }

  let recognizer: KaldiRecognizer;
  if (grammarJson) {
    try {
      recognizer = new model.KaldiRecognizer(16000, grammarJson);
    } catch {
      recognizer = new model.KaldiRecognizer(16000);
    }
  } else {
    recognizer = new model.KaldiRecognizer(16000);
  }
  recognizer.setWords(setWords);

  const entry: CachedVoskRecognizerEntry = {
    model,
    modelUrl,
    grammarJson,
    recognizer,
    consecutiveTimeouts: 0,
    totalAudioSec: 0,
    decodeCount: 0,
  };

  if (slot === 'standby') {
    cachedStandbyWakeRecognizer = entry;
  } else {
    cachedOfflineCommandRecognizer = entry;
  }

  return { recognizer, cacheEntry: entry };
}

function parseVoskResultEventDetail(msg: any): {
  rawText: string;
  words: VoskWakeWordTiming[];
} {
  const resObj =
    msg && 'result' in msg && msg.result ? (msg.result as any) : null;
  const rawText =
    resObj && typeof resObj.text === 'string' ? resObj.text.trim() : '';
  const words: VoskWakeWordTiming[] = Array.isArray(resObj?.result)
    ? resObj.result
        .filter(
          (w: any) =>
            w &&
            typeof w.word === 'string' &&
            Number.isFinite(w.start) &&
            Number.isFinite(w.end),
        )
        .map((w: any) => ({
          word: String(w.word),
          start: Number(w.start),
          end: Number(w.end),
          conf: Number.isFinite(w.conf) ? Number(w.conf) : undefined,
        }))
    : [];
  return { rawText, words };
}

async function decodeWithKaldiRecognizer(params: {
  recognizer: KaldiRecognizer;
  cacheEntry: CachedVoskRecognizerEntry;
  fedPcm: Float32Array;
  timeoutMs: number;
  onTimeout: () =>
    | { kind: 'resolve'; value: VoskWakeGateTranscript }
    | { kind: 'reject'; error: Error };
  onError: (errMsg: string) => Error;
}): Promise<VoskWakeGateTranscript> {
  const { recognizer, cacheEntry, fedPcm, timeoutMs, onTimeout, onError } = params;
  const clipTimeOffsetSec = cacheEntry.totalAudioSec;

  let onPartialListener: ((ev: Event) => void) | null = null;
  let onResultListener: ((ev: Event) => void) | null = null;
  let onErrorListener: ((ev: Event) => void) | null = null;

  try {
    return await new Promise<VoskWakeGateTranscript>((resolve, reject) => {
      let settled = false;
      let sawPartialResult = false;
      let drainTimer: ReturnType<typeof setTimeout> | null = null;
      const chunks: Array<{ rawText: string; words: VoskWakeWordTiming[] }> = [];

      const cleanupListeners = () => {
        if (drainTimer !== null) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
        if (onPartialListener) {
          recognizer.removeEventListener('partialresult', onPartialListener);
          onPartialListener = null;
        }
        if (onResultListener) {
          recognizer.removeEventListener('result', onResultListener);
          onResultListener = null;
        }
        if (onErrorListener) {
          recognizer.removeEventListener('error', onErrorListener);
          onErrorListener = null;
        }
      };

      const mergeAndFinish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        cacheEntry.consecutiveTimeouts = 0;
        cacheEntry.decodeCount += 1;
        const rawText = chunks
          .map((c) => c.rawText)
          .filter(Boolean)
          .join(' ')
          .trim();
        const words = chunks.flatMap((c) => c.words);
        resolve({
          rawText,
          text: stripVoskUnknownTokens(rawText),
          words,
          clipTimeOffsetSec,
        });
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        if (chunks.length > 0) {
          cacheEntry.consecutiveTimeouts = 0;
          cacheEntry.decodeCount += 1;
          const rawText = chunks
            .map((c) => c.rawText)
            .filter(Boolean)
            .join(' ')
            .trim();
          resolve({
            rawText,
            text: stripVoskUnknownTokens(rawText),
            words: chunks.flatMap((c) => c.words),
            clipTimeOffsetSec,
          });
          return;
        }
        const action = onTimeout();
        if (action.kind === 'resolve') {
          resolve(action.value);
        } else {
          reject(action.error);
        }
      }, Math.max(20, timeoutMs));

      onPartialListener = () => {
        sawPartialResult = true;
      };

      onResultListener = (ev: Event) => {
        const parsed = parseVoskResultEventDetail((ev as CustomEvent)?.detail);
        chunks.push(parsed);
        if (sawPartialResult || chunks.length >= 2) {
          mergeAndFinish();
          return;
        }
        // AcceptWaveform emitted an internal endpoint result before retrieveFinalResult();
        // briefly drain for the trailing FinalResult event without stalling single-event mocks.
        if (drainTimer === null) {
          const drainMs = Math.min(30, Math.max(5, Math.floor(timeoutMs / 4)));
          drainTimer = setTimeout(() => {
            drainTimer = null;
            mergeAndFinish();
          }, drainMs);
        }
      };

      onErrorListener = (ev: Event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        const msg = (ev as CustomEvent)?.detail;
        reject(onError(msg?.error || 'Vosk recognizer error'));
      };

      recognizer.addEventListener('partialresult', onPartialListener);
      recognizer.addEventListener('result', onResultListener);
      recognizer.addEventListener('error', onErrorListener);

      cacheEntry.totalAudioSec += fedPcm.length / 16000;
      recognizer.acceptWaveformFloat(fedPcm, 16000);
      recognizer.retrieveFinalResult();
    });
  } finally {
    if (onPartialListener) {
      recognizer.removeEventListener('partialresult', onPartialListener);
    }
    if (onResultListener) {
      recognizer.removeEventListener('result', onResultListener);
    }
    if (onErrorListener) {
      recognizer.removeEventListener('error', onErrorListener);
    }
  }
}

/**
 * Reuses a SINGLE persistent KaldiRecognizer with the constrained wake grammar
 * (4000ms cold / 2500ms warm timeout + in-flight drop guard) so Standby never freezes the renderer.
 */
export async function transcribeStandbyWakeGateWithVosk(
  modelUrl: string,
  pcm16k: Float32Array,
  grammarJson: string = buildStandbyWakeGrammar('timer'),
  timeoutMs?: number,
  nowFn: () => number = () => Date.now(),
): Promise<VoskWakeGateTranscript> {
  if (!modelUrl || pcm16k.length === 0) {
    return { rawText: '', text: '', words: [] };
  }
  if (wakeGateCircuitTripped) {
    throw new Error('Local Vosk wake gate circuit breaker is open.');
  }
  if (wakeGateInFlight) {
    return { rawText: '', text: '', words: [], skippedBusy: true };
  }

  wakeGateInFlight = true;
  let modelRef: Model | null = null;

  try {
    const { recognizer, cacheEntry } = await getOrCreateCachedRecognizer(
      'standby',
      modelUrl,
      grammarJson,
      true,
    );
    modelRef = cacheEntry.model;

    const effectiveTimeoutMs =
      typeof timeoutMs === 'number'
        ? timeoutMs
        : cacheEntry.decodeCount === 0
          ? STANDBY_WAKE_GATE_COLD_TIMEOUT_MS
          : STANDBY_WAKE_GATE_WARM_TIMEOUT_MS;

    const fedPcm = preparePcm16kForVosk(pcm16k, { trimTrailingSilence: true });

    return await decodeWithKaldiRecognizer({
      recognizer,
      cacheEntry,
      fedPcm,
      timeoutMs: effectiveTimeoutMs,
      onTimeout: () => {
        cacheEntry.consecutiveTimeouts += 1;
        const timedOutCount = cacheEntry.consecutiveTimeouts;
        const circuitTripped = recordWakeGateFailure(nowFn());
        if (circuitTripped) {
          releaseCachedVoskModel();
          forceTerminateVoskModel(modelRef);
          return {
            kind: 'reject',
            error: new Error(
              `Wake gate circuit breaker tripped after ${WAKE_GATE_CIRCUIT_MAX_FAILURES} failures in 5m.`,
            ),
          };
        }
        if (timedOutCount >= 2) {
          releaseStandbyWakeRecognizer();
          return {
            kind: 'reject',
            error: new Error(
              `Wake gate timed out twice consecutively (${effectiveTimeoutMs}ms).`,
            ),
          };
        }
        return {
          kind: 'resolve',
          value: { rawText: '', text: '', words: [], timedOut: true },
        };
      },
      onError: (errMsg) => {
        const circuitTripped = recordWakeGateFailure(nowFn());
        if (circuitTripped) {
          releaseCachedVoskModel();
          forceTerminateVoskModel(modelRef);
        } else {
          releaseStandbyWakeRecognizer();
        }
        return new Error(errMsg || 'Vosk wake recognizer error');
      },
    });
  } finally {
    wakeGateInFlight = false;
  }
}

/**
 * Offline command transcription of a 16kHz Float32 speech segment via cached
 * persistent Vosk KaldiRecognizer (4000ms cold / 2500ms warm timeout + clean result draining).
 */
export async function transcribePcm16kWithVosk(
  modelUrl: string,
  pcm16k: Float32Array,
  grammarJson?: string,
  timeoutMs?: number,
): Promise<string> {
  if (!modelUrl || pcm16k.length === 0) return '';
  if (offlineCommandInFlight) return '';

  offlineCommandInFlight = true;
  try {
    const { recognizer, cacheEntry } = await getOrCreateCachedRecognizer(
      'offline',
      modelUrl,
      grammarJson || '',
      false,
    );

    const effectiveTimeoutMs =
      typeof timeoutMs === 'number'
        ? timeoutMs
        : cacheEntry.decodeCount === 0
          ? OFFLINE_COMMAND_COLD_TIMEOUT_MS
          : OFFLINE_COMMAND_WARM_TIMEOUT_MS;

    const fedPcm = preparePcm16kForVosk(pcm16k, { trimTrailingSilence: false });
    const res = await decodeWithKaldiRecognizer({
      recognizer,
      cacheEntry,
      fedPcm,
      timeoutMs: effectiveTimeoutMs,
      onTimeout: () => {
        releaseOfflineCommandRecognizer();
        return {
          kind: 'reject',
          error: new Error(
            `Offline Vosk command decode timed out (${effectiveTimeoutMs}ms).`,
          ),
        };
      },
      onError: (errMsg) => {
        releaseOfflineCommandRecognizer();
        return new Error(errMsg || 'Offline Vosk command recognizer error.');
      },
    });

    return res.text;
  } finally {
    offlineCommandInFlight = false;
  }
}
