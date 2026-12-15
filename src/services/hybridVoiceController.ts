import { interpretWithGeminiBridge } from './geminiVoiceClient';
import type {
  CapturedSpeechSegment,
  SileroVadEngine,
} from './sileroVadEngine';
import { isSpeaking, registerPlaybackMuteHandler } from './ttsService';
import {
  filterCommandsForStandbyWake,
  type VoiceCommand,
} from './voiceCommandParser';
import {
  buildOfflineCommandGrammar,
  buildStandbyWakeGrammar,
  classifyStandbyWakeUtterance,
  getVoskVoiceEngine,
  isWakeGateCircuitTripped,
  releaseCachedVoskModel,
  releaseStandbyWakeRecognizer,
  resetWakeGateCircuitBreaker,
  transcribePcm16kWithVosk,
  transcribeStandbyWakeGateWithVosk,
  type VoiceMicSensitivity,
  type VoskRecognitionMode,
  type VoskWakeGateTranscript,
} from './voskVoiceEngine';
import type { StudyTag } from '../types/study';
import type {
  VoiceModelProgressPayload,
  AllVoiceModelsStatusPayload,
} from '../types/global';

export type VoiceEngineMode = 'auto' | 'offline' | 'online';
export type ActiveVoiceBackend =
  | 'online-gemini'
  | 'offline-whisper'
  | 'offline-vosk'
  | 'unconfigured';
export type OfflineRamState = 'unloaded' | 'loading' | 'loaded';

export const DEFAULT_STABILITY_COOLDOWN_MS = 60_000;
export const DEFAULT_RECOVERY_PROBE_MS = 15_000;
export const CONSECUTIVE_FAIL_WINDOW_MS = 30_000;
export const QUOTA_BLIP_COOLDOWN_MS = 4_000;
const MAX_PENDING_UTTERANCES = 2;

export interface HybridEngineStatus {
  mode: VoiceEngineMode;
  activeBackend: ActiveVoiceBackend;
  wakeStage: 'off' | 'standby' | 'awake';
  offlineRamState: OfflineRamState;
  localWakeGateState: 'off' | 'active' | 'preparing' | 'fallback';
  localWakeGateNote: string | null;
  lastVoiceDiagnostic: string | null;
  inFailover: boolean;
  failoverReason: string | null;
  lastFailoverDetail: { reason: string; timestamp: number } | null;
  geminiConfigured: boolean;
  geminiModel: string;
  isOnline: boolean;
  sileroReady: boolean;
  whisperReady: boolean;
  voskReady: boolean;
}

const GENUINE_FAILOVER_CODES = new Set([
  'NETWORK',
  'TIMEOUT',
  'QUOTA',
  'SERVER',
]);

export function isGenuineConnectivityError(errorCode: string): boolean {
  return GENUINE_FAILOVER_CODES.has((errorCode || '').toUpperCase());
}

export interface HybridStateMachineOptions {
  stabilityCooldownMs?: number;
  initialMode?: VoiceEngineMode;
  initialIsOnline?: boolean;
  nowFn?: () => number;
  onStatusChange?: (status: HybridEngineStatus) => void;
  onUnloadOffline?: () => void;
}

/**
 * Pure deterministic coordinator for Hybrid Voice mode transitions,
 * lazy zero-RAM tracking, and 60s stability recovery cooldown.
 */
export class HybridVoiceStateMachine {
  private status: HybridEngineStatus;
  private readonly stabilityCooldownMs: number;
  private readonly nowFn: () => number;
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailureCount = 0;
  private firstFailureAtMs = 0;
  private quotaCooldownUntilMs = 0;
  private onStatusChange?: (status: HybridEngineStatus) => void;
  private onUnloadOffline?: () => void;

  constructor(options?: HybridStateMachineOptions) {
    this.stabilityCooldownMs =
      options?.stabilityCooldownMs ?? DEFAULT_STABILITY_COOLDOWN_MS;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.onStatusChange = options?.onStatusChange;
    this.onUnloadOffline = options?.onUnloadOffline;

    const initialIsOnline =
      options?.initialIsOnline ??
      (typeof navigator !== 'undefined' ? navigator.onLine : true);

    this.status = {
      mode: options?.initialMode ?? 'auto',
      activeBackend: 'unconfigured',
      wakeStage: 'off',
      offlineRamState: 'unloaded',
      localWakeGateState: 'off',
      localWakeGateNote: null,
      lastVoiceDiagnostic: null,
      inFailover: false,
      failoverReason: null,
      lastFailoverDetail: null,
      geminiConfigured: false,
      geminiModel: 'gemini-3.5-flash-lite',
      isOnline: initialIsOnline,
      sileroReady: false,
      whisperReady: false,
      voskReady: false,
    };

    this.recomputeBackend();
  }

  public getStatus(): HybridEngineStatus {
    return { ...this.status };
  }

  private getPreferredOfflineBackend(): ActiveVoiceBackend {
    if (this.status.whisperReady) return 'offline-whisper';
    if (this.status.voskReady) return 'offline-vosk';
    return 'unconfigured';
  }

  private recomputeBackend(): void {
    const prev = this.status.activeBackend;
    let next: ActiveVoiceBackend;

    if (this.status.mode === 'offline') {
      next = this.getPreferredOfflineBackend();
    } else if (this.status.mode === 'online') {
      next = this.status.geminiConfigured ? 'online-gemini' : 'unconfigured';
    } else {
      // Auto mode: prefer Gemini online whenever configured, online, and not in failover
      if (
        this.status.geminiConfigured &&
        this.status.isOnline &&
        !this.status.inFailover
      ) {
        next = 'online-gemini';
      } else {
        const offline = this.getPreferredOfflineBackend();
        if (offline !== 'unconfigured') {
          next = offline;
        } else if (this.status.geminiConfigured && this.status.isOnline) {
          next = 'online-gemini';
        } else {
          next = 'unconfigured';
        }
      }
    }

    this.status.activeBackend = next;
    if (prev !== next) {
      this.emit();
    }
  }

  private lastEmittedSig = '';

  private emit(): void {
    const next = this.getStatus();
    const sig = JSON.stringify(next);
    if (sig === this.lastEmittedSig) return;
    this.lastEmittedSig = sig;
    this.onStatusChange?.(next);
  }

  private cancelStabilityTimer(): void {
    if (this.stabilityTimer !== null) {
      clearTimeout(this.stabilityTimer);
      this.stabilityTimer = null;
    }
  }

  public getWakeStage(): 'off' | 'standby' | 'awake' {
    return this.status.wakeStage;
  }

  public setWakeStage(stage: 'off' | 'standby' | 'awake'): void {
    if (this.status.wakeStage !== stage) {
      this.status.wakeStage = stage;
      this.emit();
    }
  }

  /**
   * Transitions voice stage immediately whenever Gemini/parser recognizes a wake
   * word OR any valid non-sleep command so follow-up commands stay unlocked cleanly.
   */
  public applyRecognizedCommandStage(
    commands: VoiceCommand[],
  ): 'off' | 'standby' | 'awake' | null {
    const valid = commands.filter((c) => c.type !== 'ignored');
    if (valid.length === 0) return null;

    let next: 'off' | 'standby' | 'awake' | null = null;
    for (const cmd of valid) {
      if (cmd.type === 'mic_off') {
        next = 'off';
        break;
      }
      if (cmd.type === 'sleep_voice' || cmd.type === 'hide_window') {
        next = 'standby';
      } else {
        next = 'awake';
      }
    }
    if (next) {
      this.setWakeStage(next);
    }
    return next;
  }

  public shouldUseGemini(): boolean {
    return this.status.activeBackend === 'online-gemini';
  }

  public getQuotaCooldownRemainingMs(): number {
    return Math.max(0, this.quotaCooldownUntilMs - this.nowFn());
  }

  public isStabilityTimerRunning(): boolean {
    return this.stabilityTimer !== null;
  }

  public updateConfig(
    patch: Partial<{
      mode: VoiceEngineMode;
      geminiConfigured: boolean;
      geminiModel: string;
      isOnline: boolean;
      sileroReady: boolean;
      whisperReady: boolean;
      voskReady: boolean;
    }>,
  ): void {
    if (patch.mode !== undefined) {
      this.status.mode = patch.mode;
    }
    if (patch.geminiConfigured !== undefined) {
      this.status.geminiConfigured = patch.geminiConfigured;
    }
    if (patch.geminiModel !== undefined) {
      this.status.geminiModel = patch.geminiModel;
    }
    if (patch.isOnline !== undefined) {
      this.status.isOnline = patch.isOnline;
    }
    if (patch.sileroReady !== undefined) {
      this.status.sileroReady = patch.sileroReady;
    }
    if (patch.whisperReady !== undefined) {
      this.status.whisperReady = patch.whisperReady;
    }
    if (patch.voskReady !== undefined) {
      this.status.voskReady = patch.voskReady;
    }

    if (this.status.mode === 'offline') {
      this.cancelStabilityTimer();
    } else if (this.status.mode === 'online') {
      this.cancelStabilityTimer();
      this.status.inFailover = false;
      this.status.failoverReason = null;
      if (this.status.offlineRamState !== 'unloaded') {
        this.unloadOfflineNow();
      }
    } else if (
      this.status.mode === 'auto' &&
      this.status.geminiConfigured &&
      this.status.isOnline &&
      !this.status.inFailover &&
      this.status.offlineRamState !== 'unloaded'
    ) {
      this.unloadOfflineNow();
    }

    this.recomputeBackend();
    this.emit();
  }

  public setOfflineRamState(ramState: OfflineRamState): void {
    if (this.status.offlineRamState !== ramState) {
      this.status.offlineRamState = ramState;
      this.emit();
    }
  }

  public resetFailureState(): void {
    this.consecutiveFailureCount = 0;
    this.firstFailureAtMs = 0;
    this.quotaCooldownUntilMs = 0;
    this.cancelStabilityTimer();
    const changed =
      this.status.inFailover || this.status.failoverReason !== null;
    this.status.inFailover = false;
    this.status.failoverReason = null;
    this.recomputeBackend();
    if (changed) {
      this.emit();
    }
  }

  public onGeminiSuccess(): void {
    this.consecutiveFailureCount = 0;
    this.firstFailureAtMs = 0;
    this.quotaCooldownUntilMs = 0;
    if (this.status.inFailover) {
      this.status.inFailover = false;
      this.status.failoverReason = null;
      this.cancelStabilityTimer();
      if (this.status.offlineRamState !== 'unloaded') {
        this.unloadOfflineNow();
      }
      this.recomputeBackend();
      this.emit();
    }
  }

  public onGeminiFailure(
    errorCode: string,
    reason?: string,
  ): { switchedToOffline: boolean } {
    const cleanReason = reason || errorCode;
    const upperCode = (errorCode || '').toUpperCase();

    if (this.status.mode === 'online') {
      this.cancelStabilityTimer();
      this.status.failoverReason = cleanReason;
      this.emit();
      return { switchedToOffline: false };
    }

    // NEVER fail over to offline on ignored commands, empty responses, JSON glitches, or AUTH errors
    if (!isGenuineConnectivityError(upperCode)) {
      return { switchedToOffline: false };
    }

    const browserOffline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    const isNetworkOffline = !this.status.isOnline || browserOffline;

    // If internet is actually down OR we were already in failover, enter/keep offline immediately
    if (isNetworkOffline || this.status.inFailover) {
      if (browserOffline) {
        this.status.isOnline = false;
      }
      this.consecutiveFailureCount = 0;
      this.firstFailureAtMs = 0;
      this.quotaCooldownUntilMs = 0;
      this.cancelStabilityTimer();
      this.status.inFailover = true;
      this.status.failoverReason = cleanReason;
      this.status.lastFailoverDetail = {
        reason: cleanReason,
        timestamp: this.nowFn(),
      };
      const offline = this.getPreferredOfflineBackend();
      this.status.activeBackend = offline;
      this.emit();
      return { switchedToOffline: offline !== 'unconfigured' };
    }

    // Online 2-strike rule: 1 transient blip stays on online-gemini (with 4s cooldown for QUOTA);
    // only 2 consecutive failures within 30s flip Auto into offline failover.
    const now = this.nowFn();
    if (
      this.consecutiveFailureCount === 0 ||
      now - this.firstFailureAtMs > CONSECUTIVE_FAIL_WINDOW_MS
    ) {
      this.consecutiveFailureCount = 1;
      this.firstFailureAtMs = now;
      if (upperCode === 'QUOTA') {
        this.quotaCooldownUntilMs = now + QUOTA_BLIP_COOLDOWN_MS;
      }
      if (typeof console !== 'undefined' && console.warn) {
        console.warn(
          '[lapwork-voice] Transient Gemini blip (1/2 strikes):',
          cleanReason,
        );
      }
      return { switchedToOffline: false };
    }

    this.consecutiveFailureCount = 0;
    this.firstFailureAtMs = 0;
    this.quotaCooldownUntilMs = 0;
    this.cancelStabilityTimer();
    this.status.inFailover = true;
    this.status.failoverReason = cleanReason;
    this.status.lastFailoverDetail = {
      reason: cleanReason,
      timestamp: now,
    };
    const offline = this.getPreferredOfflineBackend();
    this.status.activeBackend = offline;
    this.emit();
    return { switchedToOffline: offline !== 'unconfigured' };
  }

  public onNetworkDrop(reason = 'Network unavailable'): void {
    this.cancelStabilityTimer();
    this.consecutiveFailureCount = 0;
    this.firstFailureAtMs = 0;
    this.quotaCooldownUntilMs = 0;
    this.status.isOnline = false;
    if (this.status.mode === 'auto' && this.status.geminiConfigured) {
      this.status.inFailover = true;
      this.status.failoverReason = reason;
      this.status.lastFailoverDetail = {
        reason,
        timestamp: this.nowFn(),
      };
    }
    this.recomputeBackend();
    this.emit();
  }

  public onConnectionRecovered(): void {
    // Do not reset an already-running uninterrupted 60s stability countdown
    if (this.status.isOnline && this.stabilityTimer !== null) {
      return;
    }

    this.status.isOnline = true;
    this.consecutiveFailureCount = 0;
    this.firstFailureAtMs = 0;
    this.quotaCooldownUntilMs = 0;
    this.cancelStabilityTimer();

    if (
      this.status.mode !== 'auto' ||
      !this.status.inFailover ||
      !this.status.geminiConfigured
    ) {
      this.recomputeBackend();
      this.emit();
      return;
    }

    this.stabilityTimer = setTimeout(() => {
      this.stabilityTimer = null;
      if (
        this.status.mode === 'auto' &&
        this.status.isOnline &&
        this.status.geminiConfigured
      ) {
        this.status.inFailover = false;
        this.status.failoverReason = null;
        this.unloadOfflineNow();
        this.recomputeBackend();
        this.emit();
      }
    }, this.stabilityCooldownMs);
    this.emit();
  }

  public unloadOfflineNow(): void {
    this.onUnloadOffline?.();
    this.status.offlineRamState = 'unloaded';
  }

  public dispose(): void {
    this.cancelStabilityTimer();
  }
}

export interface HybridStartContext {
  wakeWord: string;
  getWakeWord?: () => string;
  voiceEngineMode?: VoiceEngineMode;
  voskMode?: VoskRecognitionMode;
  micSensitivity?: VoiceMicSensitivity;
  getMicSensitivity?: () => VoiceMicSensitivity;
  deviceId?: string;
  localWakeGateEnabled?: boolean;
  getLocalWakeGateEnabled?: () => boolean;
  transcribeWakeGateFn?: (
    modelUrl: string,
    pcm16k: Float32Array,
    grammarJson: string,
  ) => Promise<VoskWakeGateTranscript>;
  transcribeOfflineVoskFn?: (
    modelUrl: string,
    pcm16k: Float32Array,
    grammarJson?: string,
  ) => Promise<string>;
  tags: StudyTag[];
  getCommandContext: () => {
    wakeStage: 'off' | 'standby' | 'awake';
    activeTimer: {
      status: 'idle' | 'running' | 'paused';
      lectureName: string;
      subject: string;
      netMinutes: number;
      timerMode?: 'stopwatch' | 'pomodoro';
      focusPhase?: 'focus' | 'overtime';
      onBreak?: boolean;
      breakRemainingMinutes?: number;
    };
    tags: StudyTag[];
    subjectChapters?: string[];
    canUndoDiscard: boolean;
  };
}

export type HybridEventCallback = (ev: {
  type: 'status' | 'transcript' | 'partial' | 'level' | 'error' | 'model-progress' | 'command';
  status?: 'off' | 'starting' | 'listening' | 'error';
  locale?: string;
  text?: string;
  level?: number;
  message?: string;
  progress?: VoiceModelProgressPayload;
  command?: VoiceCommand;
  commands?: VoiceCommand[];
  stage?: 'off' | 'standby' | 'awake';
}) => void;

export class ElectronHybridVoiceController {
  private readonly sm: HybridVoiceStateMachine;
  private vad: SileroVadEngine | null = null;
  private whisperWorker: Worker | null = null;
  private whisperInitPromise: Promise<void> | null = null;
  private whisperReqSeq = 0;
  private pendingWhisper = new Map<
    number,
    { resolve: (text: string) => void }
  >();

  private hfModelRootUrl: string | null = null;
  private ortBaseUrl: string | null = null;
  private voskUrl: string | null = null;

  private active = false;
  private voskLegacyFallback = false;
  private startSequence = 0;
  private unsubProgress: (() => void) | null = null;
  private utteranceQueue: Array<{
    segment: CapturedSpeechSegment;
    context: HybridStartContext;
    onEvent: HybridEventCallback;
    seq: number;
  }> = [];
  private isProcessingUtteranceQueue = false;
  private healthInterval: ReturnType<typeof setInterval> | null = null;
  private audioHealthInterval: ReturnType<typeof setInterval> | null = null;
  private playbackMuteFailsafeTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityHandler: (() => void) | null = null;
  private onlineHandler: (() => void) | null = null;
  private offlineHandler: (() => void) | null = null;
  private activeStartArgs: {
    context: HybridStartContext;
    onEvent: HybridEventCallback;
  } | null = null;
  private audioRecoveryInFlight = false;
  private audioRecoveryPromise: Promise<{
    resumedAudio: boolean;
    restarted: boolean;
  }> | null = null;
  private lastAudioRecoveryRestartAt = 0;
  private statusListeners = new Set<(status: HybridEngineStatus) => void>();
  private lastFailoverToastAt = 0;
  private onNotify?: (message: string, tone: 'info' | 'warning' | 'success') => void;
  private localWakeGateEnabled = true;
  private localWakeGateState: 'off' | 'active' | 'preparing' | 'fallback' = 'off';
  private localWakeGateNote: string | null = null;
  private lastVoiceDiagnostic: string | null = null;
  private voskWakeGateFailed = false;
  private voskBackgroundPrepInFlight = false;
  private standbyWakeCheckInFlight = false;
  private lastEmittedControllerStatusSig = '';

  public static readonly PLAYBACK_MUTE_FAILSAFE_MS = 6000;
  public static readonly AUDIO_HEALTH_INTERVAL_MS = 3000;

  constructor() {
    this.sm = new HybridVoiceStateMachine({
      stabilityCooldownMs: DEFAULT_STABILITY_COOLDOWN_MS,
      onStatusChange: (status) => {
        const merged: HybridEngineStatus = {
          ...status,
          localWakeGateState: this.localWakeGateState,
          localWakeGateNote: this.localWakeGateNote,
          lastVoiceDiagnostic: this.lastVoiceDiagnostic,
        };
        for (const listener of this.statusListeners) {
          listener(merged);
        }
      },
      onUnloadOffline: () => {
        this.terminateOfflineDecoders();
      },
    });
  }

  public getSnapshot(): HybridEngineStatus {
    return {
      ...this.sm.getStatus(),
      localWakeGateState: this.localWakeGateState,
      localWakeGateNote: this.localWakeGateNote,
      lastVoiceDiagnostic: this.lastVoiceDiagnostic,
    };
  }

  private setLastVoiceDiagnostic(diagnostic: string | null): void {
    if (this.lastVoiceDiagnostic === diagnostic) return;
    this.lastVoiceDiagnostic = diagnostic;
    this.emitCurrentSnapshot();
  }

  private syncLocalWakeGateStatus(): void {
    const st = this.sm.getStatus();
    if (!this.localWakeGateEnabled || st.mode !== 'auto') {
      this.setLocalWakeGateDiagnostics('off', null);
      return;
    }
    if (this.voskWakeGateFailed || isWakeGateCircuitTripped()) {
      this.setLocalWakeGateDiagnostics(
        'fallback',
        this.localWakeGateNote || 'Local wake unavailable — using Gemini Standby gate',
      );
      return;
    }
    if (this.voskUrl) {
      this.setLocalWakeGateDiagnostics('active', '0 Gemini calls in Standby');
    } else {
      this.setLocalWakeGateDiagnostics('preparing', 'Preparing local wake model');
    }
  }

  public setLocalWakeGateEnabled(enabled: boolean): void {
    this.localWakeGateEnabled = enabled;
    if (!enabled) {
      if (!this.sm.getStatus().inFailover && this.sm.getStatus().mode !== 'offline') {
        releaseCachedVoskModel();
      }
    } else {
      this.voskWakeGateFailed = false;
      resetWakeGateCircuitBreaker();
    }
    this.syncLocalWakeGateStatus();
    this.emitCurrentSnapshot();
  }

  private setLocalWakeGateDiagnostics(
    state: 'off' | 'active' | 'preparing' | 'fallback',
    note: string | null,
  ): void {
    if (this.localWakeGateState === state && this.localWakeGateNote === note) {
      return;
    }
    this.localWakeGateState = state;
    this.localWakeGateNote = note;
    this.emitCurrentSnapshot();
  }

  private emitCurrentSnapshot(): void {
    const snap = this.getSnapshot();
    const sig = JSON.stringify(snap);
    if (sig === this.lastEmittedControllerStatusSig) return;
    this.lastEmittedControllerStatusSig = sig;
    for (const listener of this.statusListeners) {
      listener(snap);
    }
  }

  public subscribeStatus(
    cb: (status: HybridEngineStatus) => void,
  ): () => void {
    this.statusListeners.add(cb);
    cb(this.getSnapshot());
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  public setNotificationCallback(
    cb: ((message: string, tone: 'info' | 'warning' | 'success') => void) | undefined,
  ): void {
    this.onNotify = cb;
  }

  public setEngineMode(mode: VoiceEngineMode): void {
    this.sm.updateConfig({ mode });
    if (mode === 'online') {
      this.voskWakeGateFailed = false;
      this.standbyWakeCheckInFlight = false;
    }
    this.syncLocalWakeGateStatus();
    this.emitCurrentSnapshot();
  }

  public async notifyGeminiKeysChanged(): Promise<HybridEngineStatus> {
    this.sm.resetFailureState();
    return this.refreshElectronState();
  }

  public setMicSensitivity(sensitivity?: VoiceMicSensitivity): void {
    this.vad?.setMicSensitivity(sensitivity);
    if (this.voskLegacyFallback) {
      getVoskVoiceEngine().setMicSensitivity(sensitivity);
    }
  }

  private clearPlaybackMuteFailsafe(): void {
    if (this.playbackMuteFailsafeTimer !== null) {
      clearTimeout(this.playbackMuteFailsafeTimer);
      this.playbackMuteFailsafeTimer = null;
    }
  }

  public setPlaybackMuted(
    muted: boolean,
    maxMs: number = ElectronHybridVoiceController.PLAYBACK_MUTE_FAILSAFE_MS,
  ): void {
    this.clearPlaybackMuteFailsafe();
    this.vad?.setPlaybackMuted(muted);
    if (muted) {
      const safeMaxMs = Math.max(10, maxMs);
      this.playbackMuteFailsafeTimer = setTimeout(() => {
        this.playbackMuteFailsafeTimer = null;
        this.vad?.setPlaybackMuted(false);
      }, safeMaxMs);
    }
  }

  public async ensureAudioAlive(
    nowMs = Date.now(),
  ): Promise<{ resumedAudio: boolean; restarted: boolean }> {
    if (this.audioRecoveryPromise) {
      return this.audioRecoveryPromise;
    }
    if (!this.active || !this.vad || this.audioRecoveryInFlight) {
      return { resumedAudio: false, restarted: false };
    }
    const run = (async () => {
      if (!this.active || !this.vad) {
        return { resumedAudio: false, restarted: false };
      }
      if (
        !isSpeaking() &&
        this.playbackMuteFailsafeTimer === null &&
        this.vad.isPlaybackMuted()
      ) {
        this.setPlaybackMuted(false);
      }
      const health = await this.vad.ensureAudioAlive(nowMs);
      if (
        this.active &&
        health.needsRestart &&
        !this.audioRecoveryInFlight &&
        this.activeStartArgs &&
        nowMs - this.lastAudioRecoveryRestartAt >= 10_000
      ) {
        this.lastAudioRecoveryRestartAt = nowMs;
        this.audioRecoveryInFlight = true;
        const savedArgs = this.activeStartArgs;
        try {
          await this.start(savedArgs.context, savedArgs.onEvent);
          return { resumedAudio: health.resumedAudio, restarted: true };
        } catch {
          return { resumedAudio: health.resumedAudio, restarted: false };
        } finally {
          this.audioRecoveryInFlight = false;
        }
      }
      return { resumedAudio: health.resumedAudio, restarted: false };
    })();

    this.audioRecoveryPromise = run;
    try {
      return await run;
    } finally {
      if (this.audioRecoveryPromise === run) {
        this.audioRecoveryPromise = null;
      }
    }
  }

  public setStage(stage: 'off' | 'standby' | 'awake'): void {
    this.sm.setWakeStage(stage);
    this.vad?.setStage(stage);
  }

  public getStage(): 'off' | 'standby' | 'awake' {
    return this.sm.getWakeStage();
  }

  public async refreshElectronState(): Promise<HybridEngineStatus> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return this.getSnapshot();

    const [statuses, gemini] = await Promise.all([
      api.voiceGetAllModelStatuses?.().catch(() => null),
      api.voiceGetGeminiConfig?.().catch(() => null),
    ]);

    this.applyElectronMetadata(statuses, gemini);
    return this.getSnapshot();
  }

  private applyElectronMetadata(
    statuses: AllVoiceModelsStatusPayload | null | undefined,
    gemini:
      | { configured: boolean; model: string }
      | null
      | undefined,
    mode?: VoiceEngineMode,
  ): void {
    const patch: Parameters<HybridVoiceStateMachine['updateConfig']>[0] = {
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    };
    if (mode !== undefined) {
      patch.mode = mode;
    }
    if (statuses) {
      patch.sileroReady = Boolean(statuses.silero?.ready);
      patch.whisperReady = Boolean(statuses.whisper?.ready);
      patch.voskReady = Boolean(statuses.vosk?.ready);
    }
    if (gemini) {
      patch.geminiConfigured = Boolean(gemini.configured);
      patch.geminiModel = gemini.model || 'gemini-3.5-flash-lite';
    }
    this.sm.updateConfig(patch);
    this.syncLocalWakeGateStatus();
  }

  public async start(
    context: HybridStartContext,
    onEvent: HybridEventCallback,
  ): Promise<void> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voicePrepareHybridRuntime) {
      onEvent({ type: 'error', message: 'Electron voice bridge unavailable.' });
      return;
    }

    const seq = ++this.startSequence;
    await this.stopInternal({ preserveOfflineState: false, bumpSequence: false });
    if (seq !== this.startSequence) return;

    onEvent({ type: 'status', status: 'starting', locale: 'hybrid' });

    if (api.onVoiceModelProgress) {
      this.unsubProgress = api.onVoiceModelProgress((progress) => {
        if (seq !== this.startSequence) return;
        onEvent({ type: 'model-progress', progress });
      });
    }

    try {
      const [prep, gemini] = await Promise.all([
        api.voicePrepareHybridRuntime({ downloadSileroIfMissing: true }),
        api.voiceGetGeminiConfig?.().catch(() => null),
      ]);
      if (seq !== this.startSequence) return;

      // Apply mode + Gemini configuration + model readiness atomically AFTER key check settles
      this.applyElectronMetadata(
        prep.statuses,
        gemini,
        context.voiceEngineMode,
      );
      this.hfModelRootUrl = prep.hfModelRootUrl ?? null;
      this.ortBaseUrl = prep.ortBaseUrl ?? null;
      this.voskUrl = prep.voskUrl ?? null;
      this.voskWakeGateFailed = false;
      resetWakeGateCircuitBreaker();
      this.localWakeGateEnabled =
        context.getLocalWakeGateEnabled?.() ??
        context.localWakeGateEnabled ??
        true;

      if (this.localWakeGateEnabled && this.sm.getStatus().mode === 'auto') {
        if (this.voskUrl) {
          this.setLocalWakeGateDiagnostics('active', '0 Gemini calls in Standby');
        } else {
          this.setLocalWakeGateDiagnostics(
            'preparing',
            'Vosk wake model not cached — downloading or using Gemini Standby fallback',
          );
          this.prepareLocalWakeModelInBackground(seq);
        }
      } else {
        this.setLocalWakeGateDiagnostics('off', null);
      }

      // Graceful fallback if Silero VAD download fails (e.g. completely offline before first run)
      if (!prep.ok || !prep.sileroUrl || !prep.ortBaseUrl) {
        if (prep.voskUrl && prep.statuses?.vosk?.ready) {
          this.voskLegacyFallback = true;
          this.active = true;
          this.activeStartArgs = { context, onEvent };
          this.attachConnectivityWatchers();
          void api.voiceSetPowerSaveBlocker?.(true)?.catch(() => {});
          await this.startLegacyVoskMic(context, prep.voskUrl, onEvent, seq);
          return;
        }
        onEvent({
          type: 'error',
          message:
            prep.error ||
            'Connect briefly once so Lapwork can cache the 2.3 MB Silero VAD model.',
        });
        return;
      }

      const st = this.sm.getStatus();
      if (st.activeBackend === 'unconfigured') {
        const msg =
          st.mode === 'online'
            ? 'Online mode selected, but no Gemini API key is configured.'
            : 'No voice decoder available. Add a Gemini API key or download Offline Whisper / Vosk in Settings -> Voice.';
        onEvent({ type: 'error', message: msg });
        return;
      }

      this.activeStartArgs = { context, onEvent };
      this.attachConnectivityWatchers();
      this.active = true;

      if (!this.vad) {
        const { SileroVadEngine: Ctor } = await import('./sileroVadEngine');
        if (seq !== this.startSequence) return;
        this.vad = new Ctor();
      }

      registerPlaybackMuteHandler((muted) => {
        this.setPlaybackMuted(muted);
      });

      const initialStage =
        context.getCommandContext().wakeStage === 'awake' ? 'awake' : 'standby';
      this.setStage(initialStage);

      await this.vad.start(
        prep.sileroUrl,
        prep.ortBaseUrl,
        {
          getWakeStage: () => {
            const smStage = this.sm.getWakeStage();
            if (smStage !== 'off') return smStage;
            return context.getCommandContext().wakeStage;
          },
          shouldSuppressInput: () => isSpeaking(),
          onLevel: (level) => {
            if (seq !== this.startSequence || !this.active) return;
            onEvent({ type: 'level', level });
          },
          onSpeechStateChange: (isSpeech) => {
            if (seq !== this.startSequence || !this.active) return;
            if (isSpeech) {
              onEvent({ type: 'partial', text: 'Listening...' });
            }
          },
          onSpeechSegment: (segment) => {
            if (seq !== this.startSequence || !this.active) return;
            this.enqueueSpeechSegment(segment, context, onEvent, seq);
          },
          onSegmentDropped: (info) => {
            if (seq !== this.startSequence || !this.active) return;
            onEvent({ type: 'partial', text: '' });
            this.setLastVoiceDiagnostic(
              info.reason === 'too-quiet'
                ? `Last clip: dropped (too quiet ${Math.round(info.speechRmsDb)} dB)`
                : `Last clip: dropped (too short ${info.speechDurationMs} ms)`,
            );
          },
          onError: (_code, message) => {
            if (seq !== this.startSequence) return;
            onEvent({ type: 'error', message });
          },
        },
        {
          micSensitivity:
            context.getMicSensitivity?.() ?? context.micSensitivity,
          deviceId: context.deviceId,
        },
      );

      if (seq !== this.startSequence) {
        await this.vad?.stop();
        return;
      }

      void api.voiceSetPowerSaveBlocker?.(true)?.catch(() => {});

      onEvent({
        type: 'status',
        status: 'listening',
        locale: this.sm.shouldUseGemini() ? 'gemini-audio' : 'offline-vad',
      });
    } catch (err: any) {
      if (seq !== this.startSequence) return;
      await this.stop();
      onEvent({
        type: 'error',
        message: err?.message || 'Failed to start hybrid voice engine.',
      });
    }
  }

  private async startLegacyVoskMic(
    context: HybridStartContext,
    voskUrl: string,
    onEvent: HybridEventCallback,
    seq: number,
  ): Promise<void> {
    const mode = context.voskMode === 'open' ? 'open' : 'focused';
    const grammarJson =
      mode === 'focused'
        ? buildOfflineCommandGrammar(
            context.getWakeWord?.() || context.wakeWord,
            context.tags,
          )
        : undefined;

    const resolvedMicSensitivity =
      context.getMicSensitivity?.() ?? context.micSensitivity;
    await getVoskVoiceEngine().start(
      {
        modelUrl: voskUrl,
        deviceId: context.deviceId,
        mode,
        grammarJson,
        micSensitivity: resolvedMicSensitivity,
      },
      {
        onStatus: (status, locale) => {
          if (seq !== this.startSequence) return;
          onEvent({ type: 'status', status, locale });
        },
        onLevel: (level) => {
          if (seq !== this.startSequence) return;
          onEvent({ type: 'level', level });
        },
        onPartial: (text) => {
          if (seq !== this.startSequence) return;
          onEvent({ type: 'partial', text });
        },
        onResult: (text) => {
          if (seq !== this.startSequence) return;
          onEvent({ type: 'transcript', text });
        },
        onError: (message) => {
          if (seq !== this.startSequence) return;
          onEvent({ type: 'error', message });
        },
      },
    );
  }

  private enqueueSpeechSegment(
    segment: CapturedSpeechSegment,
    context: HybridStartContext,
    onEvent: HybridEventCallback,
    seq: number,
  ): void {
    const wakeStage = context.getCommandContext().wakeStage;
    // Drop/coalesce overlapping Standby clips if wake gate is already decoding so WASM never queues a backlog
    if (
      wakeStage !== 'awake' &&
      (this.standbyWakeCheckInFlight || this.isProcessingUtteranceQueue)
    ) {
      return;
    }
    // Queue up to MAX_PENDING_UTTERANCES pending clips in FIFO order (drop oldest pending only on overflow)
    if (this.utteranceQueue.length >= MAX_PENDING_UTTERANCES) {
      this.utteranceQueue.shift();
    }
    this.utteranceQueue.push({ segment, context, onEvent, seq });
    if (!this.isProcessingUtteranceQueue) {
      void this.drainSpeechQueue();
    }
  }

  private async drainSpeechQueue(): Promise<void> {
    if (this.isProcessingUtteranceQueue) return;
    this.isProcessingUtteranceQueue = true;
    try {
      while (this.utteranceQueue.length > 0 && this.active) {
        const next = this.utteranceQueue.shift()!;
        if (next.seq !== this.startSequence || !this.active) break;

        if (this.sm.shouldUseGemini()) {
          const waitMs = this.sm.getQuotaCooldownRemainingMs();
          if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
            if (next.seq !== this.startSequence || !this.active) break;
          }
        }

        await this.handleSpeechSegment(
          next.segment,
          next.context,
          next.onEvent,
          next.seq,
        );
      }
    } finally {
      this.isProcessingUtteranceQueue = false;
    }
  }

  private prepareLocalWakeModelInBackground(seq: number): void {
    if (this.voskBackgroundPrepInFlight || this.voskUrl) return;
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voicePrepareModel) {
      this.setLocalWakeGateDiagnostics(
        'fallback',
        'Local Vosk bridge unavailable — using Gemini Standby gate',
      );
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }

    this.voskBackgroundPrepInFlight = true;
    void api
      .voicePrepareModel()
      .then((res) => {
        if (seq !== this.startSequence || !this.active) return;
        if (res?.ok && res.modelUrl) {
          this.voskUrl = res.modelUrl;
          this.sm.updateConfig({ voskReady: true });
          this.setLocalWakeGateDiagnostics('active', '0 Gemini calls in Standby');
        } else {
          console.warn(
            '[lapwork-voice] Local Vosk wake model download failed; using Gemini Standby fallback:',
            res?.error || 'Unknown error',
          );
          this.setLocalWakeGateDiagnostics(
            'fallback',
            res?.error || 'Local wake gate unavailable — using Gemini Standby gate',
          );
        }
      })
      .catch((err) => {
        if (seq !== this.startSequence || !this.active) return;
        console.warn(
          '[lapwork-voice] Local Vosk wake model init failed; using Gemini Standby fallback:',
          err,
        );
        this.setLocalWakeGateDiagnostics(
          'fallback',
          err?.message || 'Local wake gate unavailable — using Gemini Standby gate',
        );
      })
      .finally(() => {
        this.voskBackgroundPrepInFlight = false;
      });
  }

  public async handleSpeechSegment(
    segment: CapturedSpeechSegment,
    context: HybridStartContext,
    onEvent: HybridEventCallback,
    seq: number = this.startSequence,
    options?: {
      localWakeModelUrl?: string;
      localOfflineVoskUrl?: string;
      bypassActiveCheck?: boolean;
    },
  ): Promise<void> {
    const cmdCtx = context.getCommandContext();
    const activeWakeWord = context.getWakeWord?.() || context.wakeWord;
    const wakeGateEnabled =
      context.getLocalWakeGateEnabled?.() ??
      context.localWakeGateEnabled ??
      this.localWakeGateEnabled;

    if (this.sm.shouldUseGemini()) {
      let localGateConfirmedWake = false;
      const effectiveVoskUrl = options?.localWakeModelUrl ?? this.voskUrl;
      const currentMode = this.sm.getStatus().mode;
      const resolvedSensitivity =
        context.getMicSensitivity?.() ?? context.micSensitivity;

      // Local Wake Gate runs ONLY in Auto mode during Standby.
      // Online-only mode ALWAYS bypasses Vosk completely and sends straight to Gemini.
      if (
        currentMode === 'auto' &&
        wakeGateEnabled &&
        cmdCtx.wakeStage !== 'awake' &&
        effectiveVoskUrl &&
        !this.voskWakeGateFailed &&
        !isWakeGateCircuitTripped()
      ) {
        if (this.standbyWakeCheckInFlight) {
          onEvent({ type: 'partial', text: '' });
          return;
        }
        this.standbyWakeCheckInFlight = true;
        let fallbackToGeminiReason: string | null = null;
        try {
          const grammarJson = buildStandbyWakeGrammar(activeWakeWord);
          const wakeTransFn =
            context.transcribeWakeGateFn ?? transcribeStandbyWakeGateWithVosk;
          const localRes = await wakeTransFn(
            effectiveVoskUrl,
            segment.pcm16k,
            grammarJson,
          );
          if (
            !options?.bypassActiveCheck &&
            (seq !== this.startSequence || !this.active)
          ) {
            return;
          }

          if (localRes.skippedBusy) {
            onEvent({ type: 'partial', text: '' });
            this.setLastVoiceDiagnostic('Last clip: skipped (wake gate busy)');
            return;
          }

          if (localRes.timedOut) {
            fallbackToGeminiReason =
              'Local wake timed out — falling back to Gemini Standby gate';
            this.setLocalWakeGateDiagnostics('fallback', fallbackToGeminiReason);
          } else {
            this.setLocalWakeGateDiagnostics('active', '0 Gemini calls in Standby');

            const classification = classifyStandbyWakeUtterance({
              rawText: localRes.rawText || localRes.text,
              words: localRes.words,
              pcm16k: segment.pcm16k,
              clipTimeOffsetSec: localRes.clipTimeOffsetSec,
              speechDurationMs: segment.speechDurationMs,
              speechRmsDb: segment.speechRmsDb,
              micSensitivity: resolvedSensitivity,
              wakeWord: activeWakeWord,
              canUndoDiscard: cmdCtx.canUndoDiscard,
            });

            if (classification.action === 'ignore') {
              const heardPreview = (localRes.rawText || localRes.text || '').trim();
              this.setLastVoiceDiagnostic(
                heardPreview
                  ? `Last clip: "${heardPreview}" (local, ignored)`
                  : 'Last clip: [non-wake speech] (local, ignored)',
              );
              onEvent({ type: 'partial', text: '' });
              return;
            }

            if (classification.action === 'undo_local') {
              this.setLastVoiceDiagnostic('Last heard: "undo" (local) -> Undo');
              onEvent({
                type: 'command',
                command: { type: 'undo_discard' },
                commands: [{ type: 'undo_discard' }],
                text: localRes.text || 'undo',
              });
              return;
            }

            if (classification.action === 'wake_only') {
              const wakeWordObj = (localRes.words || []).find((w) =>
                (w.word || '').toLowerCase().includes(activeWakeWord.toLowerCase()),
              );
              const confPart =
                typeof wakeWordObj?.conf === 'number'
                  ? `, conf ${wakeWordObj.conf.toFixed(2)}`
                  : '';
              this.setLastVoiceDiagnostic(
                `Last heard: "${classification.wakeTranscript}" (local${confPart}) -> Awake`,
              );
              const nextStage = this.sm.applyRecognizedCommandStage([
                { type: 'wake' },
              ]);
              if (nextStage) {
                this.vad?.setStage(nextStage);
              }
              onEvent({
                type: 'command',
                command: { type: 'wake' },
                commands: [{ type: 'wake' }],
                text: classification.wakeTranscript,
                ...(nextStage ? { stage: nextStage } : {}),
              });
              return;
            }

            // 'wake_and_forward': transition locally to Awake and forward EXACT original WAV clip to Gemini
            localGateConfirmedWake = true;
            this.sm.setWakeStage('awake');
            this.vad?.setStage('awake');
          }
        } catch (err: any) {
          this.voskWakeGateFailed = true;
          releaseCachedVoskModel();
          console.warn(
            '[lapwork-voice] Local Vosk wake gate failed; falling back to Gemini Standby gate:',
            err,
          );
          fallbackToGeminiReason =
            err?.message || 'Local Vosk wake gate failed — using Gemini Standby gate';
          this.setLocalWakeGateDiagnostics('fallback', fallbackToGeminiReason);
        } finally {
          this.standbyWakeCheckInFlight = false;
        }
        if (fallbackToGeminiReason) {
          this.setLastVoiceDiagnostic(fallbackToGeminiReason);
        }
      }

      onEvent({ type: 'partial', text: 'Understanding...' });
      const res = await interpretWithGeminiBridge({
        wavBase64: segment.wavBase64,
        wakeWord: activeWakeWord,
        wakeStage:
          localGateConfirmedWake || cmdCtx.wakeStage === 'awake'
            ? 'awake'
            : 'standby',
        activeTimer: cmdCtx.activeTimer,
        tags: cmdCtx.tags.map((t) => ({ code: t.code, label: t.label })),
        subjectChapters: cmdCtx.subjectChapters,
        canUndoDiscard: cmdCtx.canUndoDiscard,
      });

      if (
        !options?.bypassActiveCheck &&
        (seq !== this.startSequence || !this.active)
      ) {
        return;
      }

      if (res.ok && res.command) {
        this.sm.onGeminiSuccess();
        const rawCommands = res.commands ?? [res.command];
        const transcript = res.transcript || res.command.transcript || '';

        if (cmdCtx.wakeStage !== 'awake' && !localGateConfirmedWake) {
          const gate = filterCommandsForStandbyWake(
            rawCommands,
            transcript,
            activeWakeWord,
            Boolean(cmdCtx.canUndoDiscard),
          );
          if (!gate.allowed) {
            this.setLastVoiceDiagnostic(
              transcript
                ? `Last clip: "${transcript}" (Gemini, Standby ignored)`
                : 'Last clip: [no wake word] (Gemini, ignored)',
            );
            onEvent({ type: 'partial', text: '' });
            return;
          }
          const nextStage = this.sm.applyRecognizedCommandStage(gate.commands);
          if (nextStage) {
            this.vad?.setStage(nextStage);
          }
          const summary = gate.commands.map((c) => c.type).join(', ');
          this.setLastVoiceDiagnostic(
            `Last heard: "${transcript || activeWakeWord}" (Gemini) -> ${summary}`,
          );
          onEvent({
            type: 'command',
            command: gate.commands[0],
            commands: gate.commands,
            text: transcript,
            ...(nextStage ? { stage: nextStage } : {}),
          });
          return;
        }

        const effectiveCommands =
          localGateConfirmedWake &&
          !rawCommands.some((c) => c.type === 'wake') &&
          rawCommands.some((c) => c.type !== 'ignored')
            ? ([{ type: 'wake' }, ...rawCommands] satisfies VoiceCommand[])
            : rawCommands;

        const nextStage = this.sm.applyRecognizedCommandStage(effectiveCommands);
        if (nextStage) {
          this.vad?.setStage(nextStage);
        }
        const summary = effectiveCommands.map((c) => c.type).join(', ');
        this.setLastVoiceDiagnostic(
          transcript
            ? `Last heard: "${transcript}" (Gemini) -> ${summary}`
            : `Last clip: Gemini -> ${summary}`,
        );
        onEvent({
          type: 'command',
          command: effectiveCommands[0],
          commands: effectiveCommands,
          text: transcript,
          ...(nextStage ? { stage: nextStage } : {}),
        });
        return;
      }

      const fail = this.sm.onGeminiFailure(
        res.errorCode || 'API_ERROR',
        res.error || 'Gemini failed',
      );
      this.setLastVoiceDiagnostic(
        `Last clip: Gemini error (${res.errorCode || 'API_ERROR'}${res.error ? `: ${res.error}` : ''})`,
      );
      if (!fail.switchedToOffline) {
        const stNow = this.sm.getStatus();
        if (stNow.mode === 'online') {
          if (res.errorCode === 'NO_KEY') {
            onEvent({
              type: 'error',
              message: 'Online mode selected, but no Gemini API key is configured.',
            });
          } else {
            const msg =
              res.errorCode === 'AUTH'
                ? 'Gemini API key rejected (AUTH). Check key in Settings -> Voice.'
                : res.error || 'Gemini online voice request failed.';
            this.onNotify?.(msg, 'warning');
            onEvent({ type: 'partial', text: '' });
          }
        } else {
          // Stay on online-gemini cleanly on transient API/JSON/AUTH issues
          if (res.errorCode === 'AUTH') {
            this.onNotify?.(
              'Gemini API key rejected — check key in Settings -> Voice',
              'warning',
            );
          } else if (res.errorCode === 'QUOTA') {
            this.onNotify?.(
              'Gemini rate limit reached — retrying automatically',
              'warning',
            );
          }
          onEvent({ type: 'partial', text: '' });
        }
        return;
      }

      const now = Date.now();
      if (now - this.lastFailoverToastAt > 30_000) {
        this.lastFailoverToastAt = now;
        const notice =
          res.errorCode === 'QUOTA'
            ? 'Gemini quota reached — switched cleanly to Offline backup'
            : res.errorCode === 'TIMEOUT'
              ? 'Gemini response slow — switched cleanly to Offline backup'
              : 'Network unavailable — switched cleanly to Offline backup';
        this.onNotify?.(notice, 'info');
      }
      // Fall through cleanly and replay the EXACT captured PCM clip offline!
    }

    onEvent({ type: 'partial', text: 'Understanding...' });
    const offlineOut = await this.transcribeOffline(
      segment.pcm16k,
      context,
      options?.localOfflineVoskUrl,
    );
    if (
      !options?.bypassActiveCheck &&
      (seq !== this.startSequence || !this.active)
    ) {
      return;
    }

    if (offlineOut.text) {
      this.setLastVoiceDiagnostic(
        `Last heard: "${offlineOut.text}" (${offlineOut.engine})`,
      );
      onEvent({ type: 'transcript', text: offlineOut.text });
    } else if (offlineOut.error) {
      this.setLastVoiceDiagnostic(
        `Local voice error (${offlineOut.engine}): ${offlineOut.error}`,
      );
      onEvent({ type: 'partial', text: '' });
    } else {
      this.setLastVoiceDiagnostic(
        `Last clip: [silence/unrecognized] (${offlineOut.engine})`,
      );
      onEvent({ type: 'partial', text: '' });
    }
  }

  private async transcribeOffline(
    pcm16k: Float32Array,
    context: HybridStartContext,
    voskUrlOverride?: string,
  ): Promise<{ text: string; engine: string; error?: string }> {
    // Refresh disk availability if user just downloaded Whisper/Vosk while idle
    await this.refreshElectronRuntimeUrlsIfNeeded();

    const st = this.sm.getStatus();
    let whisperErr: string | undefined;
    if (st.whisperReady && this.hfModelRootUrl && this.ortBaseUrl) {
      try {
        await this.ensureWhisperWorkerReady(
          this.hfModelRootUrl,
          this.ortBaseUrl,
        );
        const whisperText = await this.runWhisperTranscribe(pcm16k);
        if (whisperText) {
          return { text: whisperText, engine: 'offline-whisper' };
        }
      } catch (err: any) {
        whisperErr = err?.message || 'Whisper decode failed';
      }
    }

    const activeVoskUrl = voskUrlOverride ?? this.voskUrl;
    if (st.voskReady && activeVoskUrl) {
      try {
        this.sm.setOfflineRamState('loaded');
        const activeWakeWord = context.getWakeWord?.() || context.wakeWord;
        const grammarJson = buildOfflineCommandGrammar(
          activeWakeWord,
          context.tags,
        );
        const voskTransFn =
          context.transcribeOfflineVoskFn ?? transcribePcm16kWithVosk;
        const voskText = await voskTransFn(activeVoskUrl, pcm16k, grammarJson);
        return { text: voskText, engine: 'offline-vosk' };
      } catch (err: any) {
        return {
          text: '',
          engine: 'offline-vosk',
          error: err?.message || 'Vosk command decode failed',
        };
      }
    }

    if (whisperErr) {
      return { text: '', engine: 'offline-whisper', error: whisperErr };
    }
    if (!st.whisperReady && !st.voskReady) {
      return {
        text: '',
        engine: 'offline',
        error: 'No offline voice model downloaded (Settings -> Voice)',
      };
    }
    return {
      text: '',
      engine: st.whisperReady ? 'offline-whisper' : 'offline-vosk',
    };
  }

  private async refreshElectronRuntimeUrlsIfNeeded(): Promise<void> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voicePrepareHybridRuntime) return;
    const st = this.sm.getStatus();
    const whisperResolved = !st.whisperReady || Boolean(this.hfModelRootUrl);
    const voskResolved = !st.voskReady || Boolean(this.voskUrl);
    if (this.ortBaseUrl && whisperResolved && voskResolved) return;

    try {
      const prep = await api.voicePrepareHybridRuntime({
        downloadSileroIfMissing: false,
      });
      if (prep.ok) {
        this.hfModelRootUrl = prep.hfModelRootUrl ?? null;
        this.ortBaseUrl = prep.ortBaseUrl ?? null;
        this.voskUrl = prep.voskUrl ?? null;
        this.applyElectronMetadata(prep.statuses, null);
      }
    } catch {
      // ignore
    }
  }

  private async ensureWhisperWorkerReady(
    hfModelRootUrl: string,
    ortBaseUrl: string,
  ): Promise<void> {
    if (this.whisperWorker && this.whisperInitPromise) {
      return this.whisperInitPromise;
    }

    this.sm.setOfflineRamState('loading');
    const worker = new Worker(
      new URL('./offlineWhisperWorker.ts', import.meta.url),
      { type: 'module' },
    );
    this.whisperWorker = worker;

    this.whisperInitPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Offline Whisper worker initialization timed out.'));
      }, 45_000);

      worker.onmessage = (event: MessageEvent<any>) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'ready') {
          clearTimeout(timer);
          this.sm.setOfflineRamState('loaded');
          resolve();
          return;
        }
        if (msg.type === 'error') {
          clearTimeout(timer);
          reject(new Error(msg.message || 'Offline Whisper failed to load.'));
          return;
        }
        if (msg.type === 'result') {
          const entry = this.pendingWhisper.get(msg.id);
          if (entry) {
            this.pendingWhisper.delete(msg.id);
            entry.resolve(typeof msg.text === 'string' ? msg.text.trim() : '');
          }
        }
      };

      worker.onerror = (err) => {
        clearTimeout(timer);
        reject(new Error(err?.message || 'Offline Whisper worker error.'));
      };

      worker.postMessage({
        type: 'init',
        hfModelRootUrl,
        ortBaseUrl,
      });
    }).catch((err) => {
      this.terminateOfflineDecoders();
      throw err;
    });

    return this.whisperInitPromise;
  }

  private async runWhisperTranscribe(pcm16k: Float32Array): Promise<string> {
    const worker = this.whisperWorker;
    if (!worker) return '';
    const id = ++this.whisperReqSeq;

    // Copy Float32Array before transferring buffer so caller owns no dangling view
    const copy = new Float32Array(pcm16k);
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingWhisper.delete(id);
        resolve('');
      }, 15_000);

      this.pendingWhisper.set(id, {
        resolve: (text) => {
          clearTimeout(timer);
          resolve(text);
        },
      });

      worker.postMessage(
        { type: 'transcribe', id, pcm16k: copy },
        [copy.buffer],
      );
    });
  }

  private terminateOfflineDecoders(): void {
    for (const [, entry] of this.pendingWhisper) {
      entry.resolve('');
    }
    this.pendingWhisper.clear();

    if (this.whisperWorker) {
      try {
        this.whisperWorker.postMessage({ type: 'dispose' });
      } catch {}
      try {
        this.whisperWorker.terminate();
      } catch {}
      this.whisperWorker = null;
    }
    this.whisperInitPromise = null;
    releaseCachedVoskModel();
  }

  private attachConnectivityWatchers(): void {
    this.detachConnectivityWatchers();
    if (typeof window === 'undefined') return;

    this.onlineHandler = () => {
      void this.probeAndScheduleRecovery();
    };
    this.offlineHandler = () => {
      this.sm.onNetworkDrop('Internet disconnected');
    };
    window.addEventListener('online', this.onlineHandler);
    window.addEventListener('offline', this.offlineHandler);

    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => {
        if (this.active) {
          void this.ensureAudioAlive();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }

    this.healthInterval = setInterval(() => {
      const st = this.sm.getStatus();
      if (
        st.mode === 'auto' &&
        st.inFailover &&
        !this.sm.isStabilityTimerRunning() &&
        st.geminiConfigured &&
        navigator.onLine
      ) {
        void this.probeAndScheduleRecovery();
      }
    }, DEFAULT_RECOVERY_PROBE_MS);

    this.audioHealthInterval = setInterval(() => {
      if (this.active) {
        void this.ensureAudioAlive();
      }
    }, ElectronHybridVoiceController.AUDIO_HEALTH_INTERVAL_MS);
  }

  private async probeAndScheduleRecovery(): Promise<void> {
    const st = this.sm.getStatus();
    if (st.mode !== 'auto' || !st.geminiConfigured) return;
    if (!st.inFailover) return;

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voiceTestGeminiKey) return;

    try {
      const res = await api.voiceTestGeminiKey();
      if (res.ok) {
        this.sm.onConnectionRecovered();
      } else {
        this.sm.onGeminiFailure(res.errorCode || 'API_ERROR', res.error);
      }
    } catch {
      this.sm.onNetworkDrop('Connectivity probe failed');
    }
  }

  private detachConnectivityWatchers(): void {
    if (typeof window !== 'undefined') {
      if (this.onlineHandler) {
        window.removeEventListener('online', this.onlineHandler);
        this.onlineHandler = null;
      }
      if (this.offlineHandler) {
        window.removeEventListener('offline', this.offlineHandler);
        this.offlineHandler = null;
      }
    }
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.healthInterval !== null) {
      clearInterval(this.healthInterval);
      this.healthInterval = null;
    }
    if (this.audioHealthInterval !== null) {
      clearInterval(this.audioHealthInterval);
      this.audioHealthInterval = null;
    }
  }

  public async stop(_options?: { preserveOfflineState?: boolean }): Promise<void> {
    await this.stopInternal({ ..._options, bumpSequence: true });
  }

  private async stopInternal(options?: {
    preserveOfflineState?: boolean;
    bumpSequence?: boolean;
  }): Promise<void> {
    if (options?.bumpSequence !== false) {
      this.startSequence += 1;
    }
    this.active = false;
    this.activeStartArgs = null;
    this.utteranceQueue = [];
    this.voskWakeGateFailed = false;
    this.audioRecoveryInFlight = false;
    this.audioRecoveryPromise = null;
    resetWakeGateCircuitBreaker();
    this.voskBackgroundPrepInFlight = false;
    this.standbyWakeCheckInFlight = false;
    this.localWakeGateState = 'off';
    this.localWakeGateNote = null;
    this.lastEmittedControllerStatusSig = '';
    releaseStandbyWakeRecognizer();
    this.clearPlaybackMuteFailsafe();

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    void api?.voiceSetPowerSaveBlocker?.(false)?.catch(() => {});

    if (this.unsubProgress) {
      try {
        this.unsubProgress();
      } catch {}
      this.unsubProgress = null;
    }

    registerPlaybackMuteHandler(null);

    this.detachConnectivityWatchers();
    this.sm.dispose();

    if (this.voskLegacyFallback) {
      this.voskLegacyFallback = false;
      await getVoskVoiceEngine().stop();
    }

    await this.vad?.stop(true);
    this.sm.unloadOfflineNow();
  }
}

const singletonHybridController = new ElectronHybridVoiceController();

export function getHybridVoiceController(): ElectronHybridVoiceController {
  return singletonHybridController;
}
