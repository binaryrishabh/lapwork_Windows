import {
  computeNetElapsedMs,
  getTodaySessions,
  getTodayTotalMs,
  type StudyStoreState,
} from '../store/useStudyStore';
import { getLocalDateKey, type StudyTag } from '../types/study';
import { formatMs } from '../utils/formatTime';
import {
  computeSingleChapterStats,
  computeStudyStreaks,
  extractDateKey,
  shiftLocalDateKey,
} from '../utils/studyMetrics';
import {
  matchChapterAcrossCatalog,
  normalizeChapterSubjectCode,
} from '../utils/gateChapters';
import type { VoiceModelProgressPayload } from '../types/global';
import { getLapworkVoicePlugin, isAndroidNative } from './androidBridge';
import {
  getHybridVoiceController,
  type VoiceEngineMode,
} from './hybridVoiceController';
import {
  formatDurationForSpeech,
  isSpeaking,
  speakFeedback,
} from './ttsService';
import {
  formatVideoLength,
  formatVideoLengthForSpeech,
} from '../utils/videoLength';
import type { VoiceCommand } from './voiceCommandParser';
import {
  type VoiceMicSensitivity,
  type VoskRecognitionMode,
} from './voskVoiceEngine';

export type VoiceStatus = 'off' | 'starting' | 'listening' | 'error';

export interface VoiceControllerEvent {
  type:
    | 'status'
    | 'transcript'
    | 'partial'
    | 'level'
    | 'model-progress'
    | 'command'
    | 'error';
  status?: VoiceStatus;
  locale?: string;
  text?: string;
  level?: number;
  progress?: VoiceModelProgressPayload;
  command?: VoiceCommand;
  commands?: VoiceCommand[];
  stage?: 'off' | 'standby' | 'awake';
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
      voiceEngineMode?: VoiceEngineMode;
      getWakeWord?: () => string;
      getCommandContext?: () => {
        wakeStage: 'off' | 'standby' | 'awake';
        activeTimer: {
          status: 'idle' | 'running' | 'paused';
          lectureName: string;
          subject: string;
          netMinutes: number;
        };
        tags: StudyTag[];
        subjectChapters?: string[];
        canUndoDiscard: boolean;
      };
      onHybridNotify?: (
        message: string,
        tone: 'info' | 'warning' | 'success',
      ) => void;
    },
  ) => Promise<void>;
  stop: () => Promise<void>;
  setPlaybackMuted?: (muted: boolean) => void;
  setStage?: (stage: 'off' | 'standby' | 'awake') => void;
}

export interface VoiceExecutionResult {
  executed: boolean;
  feedbackText: string;
  toastMessage: string;
  tone: 'success' | 'info' | 'warning';
  hasUndoAction?: boolean;
}

export type VoiceCommandStoreSlice = Pick<
  StudyStoreState,
  | 'activeTimer'
  | 'sessions'
  | 'chapters'
  | 'settings'
  | 'start'
  | 'pause'
  | 'resume'
  | 'setActiveTag'
  | 'setActiveChapter'
  | 'setLastSavedChapter'
  | 'addChapter'
  | 'toggleChapterDone'
  | 'resolveOrCreateChapter'
  | 'renameActiveSession'
  | 'setActiveVideoDuration'
  | 'setLastSavedVideoDuration'
  | 'adjustActiveTimerByMs'
  | 'subtractActiveTime'
  | 'subtractFromSavedSession'
  | 'saveAndReset'
  | 'saveAndStartNext'
  | 'discardWithUndo'
  | 'undoLastDiscard'
  | 'refreshUndoWindowAfterSpeech'
  | 'resumeLastSession'
  | 'navigateToTab'
  | 'applyThemeCommand'
  | 'setSetting'
  | 'syncDateToSheetsNow'
  | 'flushPendingSheetSyncs'
  | 'syncNowWithCloud'
  | 'stopVoiceListening'
  | 'sleepVoiceToStandby'
>;

export async function executeVoiceCommand(
  command: VoiceCommand,
  store: VoiceCommandStoreSlice,
  options?: {
    ttsEnabled?: boolean;
    ignoreEchoSuppression?: boolean;
    suppressTts?: boolean;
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
      const fallbackSubject =
        store.activeTimer.status !== 'idle'
          ? store.activeTimer.subject || store.settings.last_subject || 'General'
          : store.activeTimer.subject && store.activeTimer.subject !== 'General'
            ? store.activeTimer.subject
            : store.settings.last_subject || 'General';
      const targetSubject = command.subject || fallbackSubject;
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
        const sub = await store.subtractActiveTime(command.minutes, nowMs);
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
      const added = await store.adjustActiveTimerByMs(command.minutes * 60_000, nowMs);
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
      const saved = await store.saveAndReset(nowMs);
      if (saved) {
        result = {
          executed: true,
          feedbackText: `Saved ${saved.name}, ${formatDurationForSpeech(saved.totalMs)}`,
          toastMessage: `Saved "${saved.name}" (${formatMs(saved.totalMs, true)})`,
          tone: 'success',
          hasUndoAction: true,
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

    case 'resume_last_session': {
      const resumed = await store.resumeLastSession(nowMs);
      if (resumed.ok && resumed.session) {
        const label = resumed.session.name || 'last session';
        const durText = formatMs(resumed.session.totalMs, true);
        result = {
          executed: true,
          feedbackText: `Resumed ${label}`,
          toastMessage: `Resumed "${label}" (${durText})`,
          tone: 'success',
        };
      } else {
        const errMsg = resumed.message || 'Could not resume session';
        result = {
          executed: false,
          feedbackText: errMsg,
          toastMessage: errMsg,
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

    case 'set_tag': {
      const applied = await store.setActiveTag(command.subject, nowMs);
      result = {
        executed: true,
        feedbackText: `Topic set to ${applied}`,
        toastMessage: `Topic set to "${applied}"`,
        tone: 'info',
      };
      break;
    }

    case 'set_chapter': {
      if (command.target === 'last_saved') {
        const updated = await store.setLastSavedChapter(command.chapter);
        if (!updated) {
          result = {
            executed: false,
            feedbackText: 'No saved session found',
            toastMessage: 'No saved session to update',
            tone: 'warning',
          };
        } else if (updated.chapter) {
          result = {
            executed: true,
            feedbackText: `Last session chapter set to ${updated.chapter}`,
            toastMessage: `Last chapter: "${updated.chapter}"`,
            tone: 'info',
          };
        } else {
          result = {
            executed: true,
            feedbackText: 'Cleared last session chapter',
            toastMessage: 'Cleared last session chapter',
            tone: 'info',
          };
        }
      } else {
        let activeSub =
          store.activeTimer.status === 'idle' &&
          store.activeTimer.subject === 'General'
            ? store.settings.last_subject || 'General'
            : store.activeTimer.subject || 'General';
        if (command.subject) {
          activeSub = await store.setActiveTag(command.subject, nowMs);
        }
        if (command.chapter === null) {
          await store.setActiveChapter(null, nowMs);
          result = {
            executed: true,
            feedbackText: 'Cleared chapter',
            toastMessage: 'Cleared active chapter',
            tone: 'info',
          };
        } else {
          const item = await store.resolveOrCreateChapter(
            activeSub,
            command.chapter,
          );
          const resolvedName = item?.name || command.chapter;
          await store.setActiveChapter(resolvedName, nowMs);
          result = {
            executed: true,
            feedbackText: `Chapter set to ${resolvedName}`,
            toastMessage: `Chapter: "${resolvedName}"`,
            tone: 'info',
          };
        }
      }
      break;
    }

    case 'mark_chapter_done': {
      const activeSub =
        command.subject ||
        (store.activeTimer.status === 'idle' &&
        store.activeTimer.subject === 'General'
          ? store.settings.last_subject || 'General'
          : store.activeTimer.subject || 'General');
      const queryChapter = (
        command.chapter ||
        store.activeTimer.chapter ||
        ''
      ).trim();

      if (!queryChapter) {
        result = {
          executed: false,
          feedbackText: 'Select or say the chapter name first',
          toastMessage: 'No chapter specified',
          tone: 'warning',
        };
        break;
      }

      let targetItem = command.subject
        ? await store.resolveOrCreateChapter(activeSub, queryChapter)
        : matchChapterAcrossCatalog(store.chapters, activeSub, queryChapter);
      if (!targetItem) {
        targetItem = await store.resolveOrCreateChapter(activeSub, queryChapter);
      }

      if (!targetItem) {
        result = {
          executed: false,
          feedbackText: 'Could not find chapter',
          toastMessage: 'Could not find chapter',
          tone: 'warning',
        };
        break;
      }

      await store.toggleChapterDone(targetItem.id, command.done);
      result = {
        executed: true,
        feedbackText: command.done
          ? `Marked ${targetItem.name} as done`
          : `Marked ${targetItem.name} as not done`,
        toastMessage: command.done
          ? `✓ ${targetItem.name} marked done`
          : `Unmarked ${targetItem.name}`,
        tone: 'success',
      };
      break;
    }

    case 'rename': {
      const updated = await store.renameActiveSession(
        command.lectureName,
        command.subject,
        nowMs,
      );
      const targetDesc = updated.lectureName
        ? updated.subject && command.subject
          ? `${updated.lectureName} (${updated.subject})`
          : updated.lectureName
        : updated.subject;
      result = {
        executed: true,
        feedbackText: `Renamed session to ${targetDesc}`,
        toastMessage: `Renamed to "${targetDesc}"`,
        tone: 'info',
      };
      break;
    }

    case 'set_video_length': {
      if (command.target === 'last_saved') {
        const updated = await store.setLastSavedVideoDuration(
          command.durationSeconds,
        );
        if (!updated) {
          result = {
            executed: false,
            feedbackText: 'No saved session found',
            toastMessage: 'No saved session to update',
            tone: 'warning',
          };
        } else if (command.durationSeconds) {
          const disp = formatVideoLength(command.durationSeconds);
          const spk = formatVideoLengthForSpeech(command.durationSeconds);
          result = {
            executed: true,
            feedbackText: `Set last lecture video length to ${spk}`,
            toastMessage: `Last lecture video: ${disp}`,
            tone: 'info',
          };
        } else {
          result = {
            executed: true,
            feedbackText: 'Cleared last lecture video length',
            toastMessage: 'Cleared last lecture video length',
            tone: 'info',
          };
        }
      } else {
        await store.setActiveVideoDuration(command.durationSeconds, nowMs);
        if (command.durationSeconds) {
          const disp = formatVideoLength(command.durationSeconds);
          const spk = formatVideoLengthForSpeech(command.durationSeconds);
          result = {
            executed: true,
            feedbackText: `Video length set to ${spk}`,
            toastMessage: `Video length: ${disp}`,
            tone: 'info',
          };
        } else {
          result = {
            executed: true,
            feedbackText: 'Cleared video length',
            toastMessage: 'Cleared video length',
            tone: 'info',
          };
        }
      }
      break;
    }

    case 'discard': {
      const discarded = await store.discardWithUndo(nowMs);
      if (discarded) {
        result = {
          executed: true,
          feedbackText: 'Discarded. Say undo.',
          toastMessage: 'Session discarded',
          tone: 'info',
          hasUndoAction: true,
        };
      } else {
        result = {
          executed: false,
          feedbackText: 'Timer is already clear',
          toastMessage: 'No active timer to discard',
          tone: 'info',
        };
      }
      break;
    }

    case 'undo_discard': {
      const restored = await store.undoLastDiscard(nowMs);
      if (restored) {
        result = {
          executed: true,
          feedbackText: 'Restored session',
          toastMessage: 'Restored session',
          tone: 'success',
        };
      } else {
        result = {
          executed: false,
          feedbackText: 'Nothing recent to undo',
          toastMessage: 'Undo window expired',
          tone: 'warning',
        };
      }
      break;
    }

    case 'navigate': {
      store.navigateToTab(command.target, command.settingsTab);
      if (
        typeof window !== 'undefined' &&
        typeof window.electronAPI?.appOpenMainFromVoice === 'function'
      ) {
        void window.electronAPI.appOpenMainFromVoice().catch(() => {});
      }
      const tabLabel =
        command.target === 'settings'
          ? command.settingsTab
            ? `${command.settingsTab === 'guard' ? 'Focus Guard' : command.settingsTab} settings`
            : 'Settings'
          : command.target === 'analytics'
            ? 'Analytics'
            : command.target === 'history'
              ? 'History'
              : 'Focus';
      result = {
        executed: true,
        feedbackText: `Opened ${tabLabel}`,
        toastMessage: `Opened ${tabLabel}`,
        tone: 'info',
      };
      break;
    }

    case 'set_theme': {
      const nextTheme = store.applyThemeCommand(command.theme);
      const label = nextTheme === 'light' ? 'Light Mode' : 'Dark Mode';
      result = {
        executed: true,
        feedbackText: `Switched to ${label}`,
        toastMessage: `Switched to ${label}`,
        tone: 'info',
      };
      break;
    }

    case 'app_action': {
      switch (command.action) {
        case 'sync_now': {
          const hasSheets = Boolean(
            (store.settings.sheets_webhook_url || '').trim(),
          );
          const hasCloud =
            store.settings.firebase_sync_enabled === 'true' &&
            Boolean(store.settings.firebase_config_json);
          if (!hasSheets && !hasCloud) {
            result = {
              executed: false,
              feedbackText: 'No sync configured yet',
              toastMessage: 'Configure Sheets or Cloud sync in Settings',
              tone: 'warning',
            };
          } else {
            const todayKey = getLocalDateKey(new Date(nowMs));
            if (hasSheets) {
              await store.flushPendingSheetSyncs();
              await store.syncDateToSheetsNow(todayKey);
            }
            if (hasCloud) {
              await store.syncNowWithCloud();
            }
            result = {
              executed: true,
              feedbackText: 'Sync complete',
              toastMessage: 'Study logs synced',
              tone: 'success',
            };
          }
          break;
        }
        case 'open_mini_window':
        case 'close_mini_window':
        case 'toggle_mini_window': {
          const api =
            typeof window !== 'undefined' ? window.electronAPI : undefined;
          if (
            command.action === 'toggle_mini_window' &&
            typeof api?.appToggleMiniWindow === 'function'
          ) {
            const res = await api.appToggleMiniWindow();
            const label = res.visible ? 'Mini timer opened' : 'Main window restored';
            result = {
              executed: true,
              feedbackText: label,
              toastMessage: label,
              tone: 'info',
            };
          } else if (typeof api?.appSetMiniWindowMode === 'function') {
            const wantOpen = command.action === 'open_mini_window';
            const res = await api.appSetMiniWindowMode(wantOpen);
            const label = res.visible ? 'Mini timer opened' : 'Main window restored';
            result = {
              executed: true,
              feedbackText: label,
              toastMessage: label,
              tone: 'info',
            };
          } else if (typeof api?.appToggleMiniWindow === 'function') {
            const res = await api.appToggleMiniWindow();
            const label = res.visible ? 'Mini timer opened' : 'Main window restored';
            result = {
              executed: true,
              feedbackText: label,
              toastMessage: label,
              tone: 'info',
            };
          } else {
            result = {
              executed: false,
              feedbackText: 'Mini window is only available on desktop',
              toastMessage: 'Mini window is only available on desktop',
              tone: 'info',
            };
          }
          break;
        }
        case 'camera_guard_on': {
          await store.setSetting('presence_auto_pause_enabled', 'true');
          result = {
            executed: true,
            feedbackText: 'Camera guard enabled',
            toastMessage: 'Camera Guard enabled',
            tone: 'success',
          };
          break;
        }
        case 'camera_guard_off': {
          await store.setSetting('presence_auto_pause_enabled', 'false');
          result = {
            executed: true,
            feedbackText: 'Camera guard disabled',
            toastMessage: 'Camera Guard disabled',
            tone: 'info',
          };
          break;
        }
        case 'mute_tts': {
          await store.setSetting('voice_tts_enabled', 'false');
          result = {
            executed: true,
            feedbackText: '',
            toastMessage: 'Voice replies muted',
            tone: 'info',
          };
          break;
        }
        case 'unmute_tts': {
          await store.setSetting('voice_tts_enabled', 'true');
          result = {
            executed: true,
            feedbackText: 'Voice replies enabled',
            toastMessage: 'Voice replies unmuted',
            tone: 'success',
          };
          break;
        }
      }
      break;
    }

    case 'query_stats': {
      const todayDate = new Date(nowMs);
      const todayKey = getLocalDateKey(todayDate);
      const activeNetMs = computeNetElapsedMs(store.activeTimer, nowMs);

      if (command.scope === 'today') {
        const todayList = getTodaySessions({ sessions: store.sessions }, todayKey);
        const totalMs =
          todayList.reduce((acc, s) => acc + Math.max(0, s.totalMs), 0) +
          activeNetMs;
        const count =
          todayList.length +
          (store.activeTimer.status !== 'idle' || activeNetMs >= 1000 ? 1 : 0);
        const speechDur = formatDurationForSpeech(totalMs);
        result = {
          executed: true,
          feedbackText: `Today's total is ${speechDur} across ${count} session${count === 1 ? '' : 's'}`,
          toastMessage: `Today: ${formatMs(totalMs, true)} (${count} session${count === 1 ? '' : 's'})`,
          tone: 'info',
        };
      } else if (command.scope === 'week') {
        const weekKeys = new Set<string>();
        for (let i = 0; i < 7; i++) {
          weekKeys.add(shiftLocalDateKey(todayKey, -i));
        }
        const weekSavedMs = store.sessions
          .filter((s) => {
            if (s.deletedAt) return false;
            const key =
              extractDateKey(s.date) ||
              extractDateKey(s.startedAt) ||
              extractDateKey(s.createdAt);
            return Boolean(key && weekKeys.has(key));
          })
          .reduce((acc, s) => acc + Math.max(0, s.totalMs), 0);
        const weekTotalMs = weekSavedMs + activeNetMs;
        const speechWeek = formatDurationForSpeech(weekTotalMs);
        result = {
          executed: true,
          feedbackText: `Last seven days total is ${speechWeek}`,
          toastMessage: `Last 7 days: ${formatMs(weekTotalMs, true)}`,
          tone: 'info',
        };
      } else if (command.scope === 'streak') {
        const streaks = computeStudyStreaks(store.sessions, todayDate);
        result = {
          executed: true,
          feedbackText: `Your current streak is ${streaks.currentStreak} day${streaks.currentStreak === 1 ? '' : 's'}`,
          toastMessage: `Streak: ${streaks.currentStreak}d (Best ${streaks.longestStreak}d)`,
          tone: 'info',
        };
      } else if (command.scope === 'chapter') {
        const activeSub =
          store.activeTimer.status === 'idle' &&
          store.activeTimer.subject === 'General'
            ? store.settings.last_subject || 'General'
            : store.activeTimer.subject || 'General';
        const queryChap = (
          command.chapter ||
          store.activeTimer.chapter ||
          ''
        ).trim();
        if (!queryChap) {
          result = {
            executed: false,
            feedbackText: 'No chapter selected',
            toastMessage: 'Select or name a chapter first',
            tone: 'warning',
          };
          break;
        }
        const matchedCat = matchChapterAcrossCatalog(
          store.chapters,
          activeSub,
          queryChap,
        );
        const resolvedName = matchedCat?.name || queryChap;
        const resolvedSub = matchedCat
          ? normalizeChapterSubjectCode(matchedCat.subject)
          : null;
        const stats = computeSingleChapterStats(
          store.sessions,
          store.chapters,
          resolvedName,
          resolvedSub,
          store.activeTimer,
          nowMs,
        );
        const speechDur = formatDurationForSpeech(stats.totalStudyMs);
        const formattedDur = formatMs(stats.totalStudyMs, true);
        result = {
          executed: true,
          feedbackText:
            stats.sessionCount === 0
              ? `No sessions logged on ${stats.chapterName} yet`
              : `${stats.chapterName} has ${speechDur} across ${stats.sessionCount} session${stats.sessionCount === 1 ? '' : 's'}`,
          toastMessage: `${stats.chapterName}: ${formattedDur} (${stats.sessionCount} session${stats.sessionCount === 1 ? '' : 's'})`,
          tone: 'info',
        };
      } else {
        const speechElapsed = formatDurationForSpeech(activeNetMs);
        const label = store.activeTimer.lectureName || store.activeTimer.subject || 'Session';
        result = {
          executed: true,
          feedbackText:
            store.activeTimer.status === 'idle' && activeNetMs < 1000
              ? 'No active session running'
              : `${label} is at ${speechElapsed}`,
          toastMessage:
            store.activeTimer.status === 'idle' && activeNetMs < 1000
              ? 'Timer is idle'
              : `${label}: ${formatMs(activeNetMs, true)}`,
          tone: 'info',
        };
      }
      break;
    }
  }

  const effectiveTtsEnabled =
    command.type === 'app_action' && command.action === 'unmute_tts'
      ? true
      : command.type === 'app_action' && command.action === 'mute_tts'
        ? false
        : ttsEnabled;

  const onSpeechDone = result.hasUndoAction
    ? () => {
        store.refreshUndoWindowAfterSpeech?.();
      }
    : undefined;

  const ttsStarted =
    result.feedbackText && !options?.suppressTts
      ? speakFeedback(
          result.feedbackText,
          effectiveTtsEnabled,
          nowMs,
          undefined,
          onSpeechDone,
        )
      : false;
  if (!ttsStarted && onSpeechDone && !options?.suppressTts) {
    // No async speech played; window already runs full UNDO_WINDOW_MS from action timestamp
  }

  if (
    result.executed &&
    (command.type === 'start' ||
      command.type === 'next' ||
      command.type === 'resume' ||
      command.type === 'resume_last_session' ||
      command.type === 'pause' ||
      command.type === 'save' ||
      command.type === 'total' ||
      command.type === 'subtract' ||
      command.type === 'add' ||
      command.type === 'set_tag' ||
      command.type === 'set_chapter' ||
      command.type === 'mark_chapter_done' ||
      command.type === 'set_video_length' ||
      command.type === 'rename' ||
      command.type === 'discard' ||
      command.type === 'undo_discard' ||
      command.type === 'query_stats' ||
      command.type === 'set_theme') &&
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

class ElectronHybridSpeechController implements VoiceController {
  async start(
    wakeWord: string,
    onEvent: (ev: VoiceControllerEvent) => void,
    options?: {
      extraTags?: string[];
      deviceId?: string;
      voskMode?: VoskRecognitionMode;
      micSensitivity?: VoiceMicSensitivity;
      tags?: StudyTag[];
      voiceEngineMode?: VoiceEngineMode;
      getWakeWord?: () => string;
      getCommandContext?: () => {
        wakeStage: 'off' | 'standby' | 'awake';
        activeTimer: {
          status: 'idle' | 'running' | 'paused';
          lectureName: string;
          subject: string;
          netMinutes: number;
        };
        tags: StudyTag[];
        subjectChapters?: string[];
        canUndoDiscard: boolean;
      };
      onHybridNotify?: (
        message: string,
        tone: 'info' | 'warning' | 'success',
      ) => void;
    },
  ): Promise<void> {
    const controller = getHybridVoiceController();
    controller.setNotificationCallback(options?.onHybridNotify);

    await controller.start(
      {
        wakeWord,
        getWakeWord: options?.getWakeWord,
        voiceEngineMode: options?.voiceEngineMode,
        deviceId: options?.deviceId,
        voskMode: options?.voskMode,
        micSensitivity: options?.micSensitivity,
        tags: options?.tags ?? [],
        getCommandContext:
          options?.getCommandContext ??
          (() => ({
            wakeStage: 'standby',
            activeTimer: {
              status: 'idle',
              lectureName: '',
              subject: 'General',
              netMinutes: 0,
            },
            tags: options?.tags ?? [],
            canUndoDiscard: false,
          })),
      },
      (ev) => {
        onEvent(ev);
      },
    );
  }

  async stop(): Promise<void> {
    await getHybridVoiceController().stop();
  }

  public setPlaybackMuted(muted: boolean): void {
    getHybridVoiceController().setPlaybackMuted(muted);
  }

  public setStage(stage: 'off' | 'standby' | 'awake'): void {
    getHybridVoiceController().setStage(stage);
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

const electronHybridController = new ElectronHybridSpeechController();
const androidController = new AndroidSpeechController();
const browserController = new BrowserSpeechController();

export function getVoiceController(): VoiceController {
  if (
    typeof window !== 'undefined' &&
    (typeof window.electronAPI?.voicePrepareHybridRuntime === 'function' ||
      typeof window.electronAPI?.voicePrepareModel === 'function')
  ) {
    return electronHybridController;
  }
  if (isAndroidNative()) {
    return androidController;
  }
  return browserController;
}
