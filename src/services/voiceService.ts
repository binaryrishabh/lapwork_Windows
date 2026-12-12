import {
  computeNetElapsedMs,
  getTodaySessions,
  getTodayTotalMs,
  type StudyStoreState,
} from '../store/useStudyStore';
import { getLocalDateKey, type StudyTag } from '../types/study';
import { formatMs } from '../utils/formatTime';
import type { VoiceModelProgressPayload } from '../types/global';
import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';
import {
  formatDurationForSpeech,
  isSpeaking,
  speakFeedback,
} from './ttsService';
import type { VoiceCommand } from './voiceCommandParser';
import {
  buildVoskGrammar,
  getVoskVoiceEngine,
  type VoiceMicSensitivity,
  type VoskRecognitionMode,
} from './voskVoiceEngine';

export type VoiceStatus = 'off' | 'starting' | 'listening' | 'error';

export interface VoiceControllerEvent {
  type: 'status' | 'transcript' | 'partial' | 'level' | 'model-progress' | 'error';
  status?: VoiceStatus;
  locale?: string;
  text?: string;
  level?: number;
  progress?: VoiceModelProgressPayload;
  confidence?: number;
  message?: string;
}

export interface VoiceController {
  start: (
    wakeWord: string,
    onEvent: (ev: VoiceControllerEvent) => void,
    options?: {
      extraTags?: string[];
      deviceId?: string;
      voskMode?: VoskRecognitionMode;
      micSensitivity?: VoiceMicSensitivity;
      tags?: StudyTag[];
    },
  ) => Promise<void>;
  stop: () => Promise<void>;
}

export interface VoiceExecutionResult {
  executed: boolean;
  feedbackText: string;
  toastMessage: string;
  tone: 'success' | 'info' | 'warning';
}

export type VoiceCommandStoreSlice = Pick<
  StudyStoreState,
  | 'activeTimer'
  | 'sessions'
  | 'settings'
  | 'start'
  | 'pause'
  | 'resume'
  | 'adjustActiveTimerByMs'
  | 'subtractActiveTime'
  | 'subtractFromSavedSession'
  | 'saveAndReset'
  | 'saveAndStartNext'
  | 'stopVoiceListening'
  | 'sleepVoiceToStandby'
>;

export async function executeVoiceCommand(
  command: VoiceCommand,
  store: VoiceCommandStoreSlice,
  options?: {
    ttsEnabled?: boolean;
    ignoreEchoSuppression?: boolean;
    nowMs?: number;
  },
): Promise<VoiceExecutionResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const ttsEnabled =
    options?.ttsEnabled ?? store.settings.voice_tts_enabled !== 'false';

  if (command.type === 'ignored') {
    return {
      executed: false,
      feedbackText: '',
      toastMessage: '',
      tone: 'info',
    };
  }

  if (!options?.ignoreEchoSuppression && isSpeaking(nowMs)) {
    return {
      executed: false,
      feedbackText: '',
      toastMessage: '',
      tone: 'info',
    };
  }

  let result: VoiceExecutionResult;

  switch (command.type) {
    case 'wake': {
      result = {
        executed: true,
        feedbackText: '',
        toastMessage: '',
        tone: 'info',
      };
      break;
    }

    case 'open_window': {
      if (
        typeof window !== 'undefined' &&
        typeof window.electronAPI?.appOpenMainFromVoice === 'function'
      ) {
        void window.electronAPI.appOpenMainFromVoice().catch(() => {});
      }
      result = {
        executed: true,
        feedbackText: 'Opened main window',
        toastMessage: 'Opened main window',
        tone: 'info',
      };
      break;
    }

    case 'hide_window': {
      if (
        typeof window !== 'undefined' &&
        typeof window.electronAPI?.appHideToTrayFromVoice === 'function'
      ) {
        void window.electronAPI.appHideToTrayFromVoice().catch(() => {});
      }
      result = {
        executed: true,
        feedbackText: 'Hidden to tray',
        toastMessage: 'Hidden to System Tray',
        tone: 'info',
      };
      break;
    }

    case 'mic_off': {
      await store.stopVoiceListening();
      result = {
        executed: true,
        feedbackText: '',
        toastMessage: 'Voice paused — click Voice to resume',
        tone: 'info',
      };
      break;
    }

    case 'sleep_voice': {
      await store.sleepVoiceToStandby();
      result = {
        executed: true,
        feedbackText: '',
        toastMessage: 'Voice returned to Standby',
        tone: 'info',
      };
      break;
    }

    case 'start': {
      const targetSubject =
        command.subject ??
        (store.activeTimer.subject || store.settings.last_subject || 'General');
      const targetName = command.lectureName;

      if (store.activeTimer.status === 'idle') {
        const finalName = targetName || store.activeTimer.lectureName;
        await store.start(finalName, targetSubject);
        const msg = finalName
          ? `Started ${finalName}`
          : 'Focus timer started';
        result = {
          executed: true,
          feedbackText: msg,
          toastMessage: msg,
          tone: 'success',
        };
      } else {
        const lectureDiffers =
          Boolean(targetName) && targetName !== store.activeTimer.lectureName;
        const subjectDiffers =
          Boolean(command.subject) &&
          command.subject !== store.activeTimer.subject;

        if (lectureDiffers || subjectDiffers) {
          const nextName = targetName || store.activeTimer.lectureName;
          const savedPrev = await store.saveAndStartNext(
            nextName,
            targetSubject,
          );
          const msg = savedPrev
            ? `Saved ${savedPrev.name} and started ${nextName || 'next session'}`
            : `Started ${nextName || 'next session'}`;
          result = {
            executed: true,
            feedbackText: msg,
            toastMessage: msg,
            tone: 'success',
          };
        } else if (store.activeTimer.status === 'paused') {
          await store.resume();
          result = {
            executed: true,
            feedbackText: 'Resumed focus timer',
            toastMessage: 'Resumed focus timer',
            tone: 'success',
          };
        } else {
          result = {
            executed: false,
            feedbackText: 'Timer is already running',
            toastMessage: 'Timer is already running',
            tone: 'info',
          };
        }
      }
      break;
    }

    case 'pause': {
      if (store.activeTimer.status === 'running') {
        await store.pause();
        result = {
          executed: true,
          feedbackText: 'Timer paused',
          toastMessage: 'Timer paused',
          tone: 'info',
        };
      } else {
        result = {
          executed: false,
          feedbackText: 'Timer is not running',
          toastMessage: 'Timer is not running',
          tone: 'warning',
        };
      }
      break;
    }

    case 'resume': {
      if (store.activeTimer.status === 'paused') {
        await store.resume();
        result = {
          executed: true,
          feedbackText: 'Timer resumed',
          toastMessage: 'Timer resumed',
          tone: 'success',
        };
      } else if (store.activeTimer.status === 'idle') {
        await store.start(
          store.activeTimer.lectureName,
          store.activeTimer.subject || store.settings.last_subject || 'General',
        );
        result = {
          executed: true,
          feedbackText: 'Focus timer started',
          toastMessage: 'Focus timer started',
          tone: 'success',
        };
      } else {
        result = {
          executed: false,
          feedbackText: 'Timer is already running',
          toastMessage: 'Timer is already running',
          tone: 'info',
        };
      }
      break;
    }

    case 'subtract': {
      if (store.activeTimer.status !== 'idle') {
        const sub = await store.subtractActiveTime(command.minutes);
        const subMins = Math.round(sub.deductedMs / 60_000);
        if (subMins > 0) {
          const remSpeech = formatDurationForSpeech(sub.remainingMs);
          result = {
            executed: true,
            feedbackText: `Subtracted ${subMins} minutes. Remaining ${remSpeech}`,
            toastMessage: `Subtracted ${subMins}m · Remaining ${formatMs(sub.remainingMs, true)}`,
            tone: 'info',
          };
        } else {
          result = {
            executed: false,
            feedbackText: 'No elapsed time left to subtract',
            toastMessage: 'No elapsed time left to subtract',
            tone: 'warning',
          };
        }
      } else {
        const todayKey = getLocalDateKey(new Date(nowMs));
        const todayList = getTodaySessions(
          { sessions: store.sessions },
          todayKey,
        ).sort((a, b) =>
          (b.endedAt || b.createdAt || '').localeCompare(
            a.endedAt || a.createdAt || '',
          ),
        );
        const latest = todayList.find((s) => s.totalMs > 0);
        if (latest) {
          const sub = await store.subtractFromSavedSession(
            latest.id,
            command.minutes,
          );
          const subMins = Math.round(sub.deductedMs / 60_000);
          const remSpeech = formatDurationForSpeech(sub.remainingMs);
          result = {
            executed: true,
            feedbackText: `Subtracted ${subMins} minutes from ${latest.name}. Remaining ${remSpeech}`,
            toastMessage: `Subtracted ${subMins}m from "${latest.name}" · Remaining ${formatMs(sub.remainingMs, true)}`,
            tone: 'info',
          };
        } else {
          result = {
            executed: false,
            feedbackText: 'No active timer or saved session today',
            toastMessage: 'No active timer or saved session today',
            tone: 'warning',
          };
        }
      }
      break;
    }

    case 'add': {
      const wasIdle = store.activeTimer.status === 'idle';
      const added = await store.adjustActiveTimerByMs(command.minutes * 60_000);
      const addMins = Math.round(added.deltaMs / 60_000);
      if (addMins > 0) {
        if (wasIdle) {
          result = {
            executed: true,
            feedbackText: `Started session with ${addMins} minutes added`,
            toastMessage: `Started session with +${addMins}m (${formatMs(added.remainingMs, true)})`,
            tone: 'success',
          };
        } else {
          const netSpeech = formatDurationForSpeech(added.remainingMs);
          result = {
            executed: true,
            feedbackText: `Added ${addMins} minutes. Total ${netSpeech}`,
            toastMessage: `Added +${addMins}m · Total ${formatMs(added.remainingMs, true)}`,
            tone: 'success',
          };
        }
      } else {
        result = {
          executed: false,
          feedbackText: 'Could not add time',
          toastMessage: 'Could not add time',
          tone: 'warning',
        };
      }
      break;
    }

    case 'save': {
      const saved = await store.saveAndReset();
      if (saved) {
        result = {
          executed: true,
          feedbackText: `Saved ${saved.name}, ${formatDurationForSpeech(saved.totalMs)}`,
          toastMessage: `Saved "${saved.name}" (${formatMs(saved.totalMs, true)})`,
          tone: 'success',
        };
      } else {
        result = {
          executed: false,
          feedbackText: 'Track at least 1 second before saving',
          toastMessage: 'Track at least 1 second before saving',
          tone: 'warning',
        };
      }
      break;
    }

    case 'next': {
      const nextName = command.lectureName;
      const savedPrev = await store.saveAndStartNext(
        nextName,
        command.subject,
      );
      const label = nextName || 'next session';
      const msg = savedPrev
        ? `Saved ${savedPrev.name} and started ${label}`
        : `Started ${label}`;
      result = {
        executed: true,
        feedbackText: msg,
        toastMessage: msg,
        tone: 'success',
      };
      break;
    }

    case 'total': {
      const todayKey = getLocalDateKey(new Date(nowMs));
      const savedTodayMs = getTodayTotalMs(
        { sessions: store.sessions },
        todayKey,
      );
      const runningNetMs = computeNetElapsedMs(store.activeTimer, nowMs);
      const totalMs = savedTodayMs + runningNetMs;
      const speechTotal = formatDurationForSpeech(totalMs);
      result = {
        executed: true,
        feedbackText: `Today's total is ${speechTotal}`,
        toastMessage: `Today's total: ${formatMs(totalMs, true)}`,
        tone: 'info',
      };
      break;
    }
  }

  if (result.feedbackText) {
    speakFeedback(result.feedbackText, ttsEnabled, nowMs);
  }

  if (
    result.executed &&
    (command.type === 'start' ||
      command.type === 'next' ||
      command.type === 'resume' ||
      command.type === 'pause' ||
      command.type === 'save' ||
      command.type === 'total' ||
      command.type === 'subtract' ||
      command.type === 'add') &&
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.appRevealFromVoice === 'function'
  ) {
    void window.electronAPI.appRevealFromVoice().catch(() => {
      // Ignore if mini reveal unavailable
    });
  }

  return result;
}

class BrowserSpeechController implements VoiceController {
  private recognition: any = null;
  private active = false;
  private onEventCb: ((ev: VoiceControllerEvent) => void) | null = null;

  async start(
    _wakeWord: string,
    onEvent: (ev: VoiceControllerEvent) => void,
  ): Promise<void> {
    await this.stop();
    this.onEventCb = onEvent;

    const SpeechRec =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition ||
          (window as any).webkitSpeechRecognition
        : null;

    if (!SpeechRec) {
      onEvent({
        type: 'error',
        message: 'Speech recognition is unavailable in this browser',
      });
      return;
    }

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = 'en-IN';

    rec.onstart = () => {
      this.active = true;
      onEvent({ type: 'status', status: 'listening', locale: rec.lang });
    };
    rec.onresult = (event: any) => {
      const last = event.results?.[event.results.length - 1];
      if (!last || !last.isFinal) return;
      const alt = last[0];
      if (alt?.transcript) {
        onEvent({
          type: 'transcript',
          text: String(alt.transcript),
          confidence:
            typeof alt.confidence === 'number' ? alt.confidence : undefined,
        });
      }
    };
    rec.onerror = (err: any) => {
      onEvent({
        type: 'error',
        message: err?.error ? `Speech error: ${err.error}` : 'Speech error',
      });
    };
    rec.onend = () => {
      if (this.active) {
        try {
          rec.start();
        } catch {
          this.active = false;
          onEvent({ type: 'status', status: 'off' });
        }
      } else {
        onEvent({ type: 'status', status: 'off' });
      }
    };

    this.recognition = rec;
    this.active = true;
    onEvent({ type: 'status', status: 'starting' });
    rec.start();
  }

  async stop(): Promise<void> {
    this.active = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this.onEventCb?.({ type: 'status', status: 'off' });
    this.onEventCb = null;
  }
}

class ElectronVoskSpeechController implements VoiceController {
  private unsubProgress: (() => void) | null = null;
  private startSequence = 0;

  async start(
    wakeWord: string,
    onEvent: (ev: VoiceControllerEvent) => void,
    options?: {
      extraTags?: string[];
      deviceId?: string;
      voskMode?: VoskRecognitionMode;
      micSensitivity?: VoiceMicSensitivity;
      tags?: StudyTag[];
    },
  ): Promise<void> {
    const api = window.electronAPI;
    if (!api?.voicePrepareModel) return;

    const seq = ++this.startSequence;
    this.clearProgressSub();

    if (api.onVoiceModelProgress) {
      this.unsubProgress = api.onVoiceModelProgress((progress) => {
        if (seq !== this.startSequence) return;
        onEvent({ type: 'model-progress', progress });
      });
    }

    onEvent({ type: 'status', status: 'starting', locale: 'en-IN' });

    try {
      const prep = await api.voicePrepareModel();
      if (seq !== this.startSequence) return;

      if (!prep.ok || !prep.modelUrl) {
        this.clearProgressSub();
        onEvent({
          type: 'error',
          message:
            prep.error || 'Failed to prepare offline en-IN voice model.',
        });
        return;
      }

      onEvent({
        type: 'model-progress',
        progress: {
          stage: 'ready',
          percent: 100,
          downloadedMb: prep.status?.sizeMb ?? 0,
          totalMb: prep.status?.sizeMb ?? 0,
        },
      });

      const voskMode: VoskRecognitionMode =
        options?.voskMode === 'open' ? 'open' : 'focused';
      const grammarJson =
        voskMode === 'focused'
          ? buildVoskGrammar(wakeWord, options?.tags ?? [])
          : undefined;

      await getVoskVoiceEngine().start(
        {
          modelUrl: prep.modelUrl,
          deviceId: options?.deviceId,
          mode: voskMode,
          grammarJson,
          micSensitivity: options?.micSensitivity,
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
          onResult: (text, confidence) => {
            if (seq !== this.startSequence) return;
            onEvent({ type: 'transcript', text, confidence });
          },
          onError: (message) => {
            if (seq !== this.startSequence) return;
            onEvent({ type: 'error', message });
          },
        },
      );
    } catch (err) {
      if (seq !== this.startSequence) return;
      this.clearProgressSub();
      onEvent({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to start offline speech engine.',
      });
    }
  }

  private clearProgressSub(): void {
    if (this.unsubProgress) {
      try {
        this.unsubProgress();
      } catch {}
      this.unsubProgress = null;
    }
  }

  async stop(): Promise<void> {
    this.startSequence++;
    this.clearProgressSub();
    await getVoskVoiceEngine().stop();
  }
}

class AndroidSpeechController implements VoiceController {
  private listenerHandle: { remove: () => Promise<void> } | null = null;

  async start(
    wakeWord: string,
    onEvent: (ev: VoiceControllerEvent) => void,
  ): Promise<void> {
    if (this.listenerHandle !== null) {
      await this.stop();
    }
    const plugin = getLapworkVoicePlugin();

    onEvent({ type: 'status', status: 'starting' });
    this.listenerHandle = await plugin.addListener('voiceEvent', (ev) => {
      onEvent({
        type: ev.type,
        status: ev.status,
        locale: ev.locale,
        text: ev.text,
        confidence: ev.confidence,
        message: ev.message,
      });
    });

    try {
      await plugin.startListening({ wakeWord });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to start Android voice';
      onEvent({ type: 'error', message });
    }
  }

  async stop(): Promise<void> {
    const plugin = getLapworkVoicePlugin();
    if (this.listenerHandle) {
      try {
        await this.listenerHandle.remove();
      } catch {
        // ignore
      }
      this.listenerHandle = null;
    }
    try {
      await plugin.stopListening();
    } catch {
      // ignore
    }
  }
}

const electronVoskController = new ElectronVoskSpeechController();
const androidController = new AndroidSpeechController();
const browserController = new BrowserSpeechController();

export function getVoiceController(): VoiceController {
  if (
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.voicePrepareModel === 'function'
  ) {
    return electronVoskController;
  }
  if (isAndroidNative()) {
    return androidController;
  }
  return browserController;
}
