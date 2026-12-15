import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Routes,
  Route,
  NavLink,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { useTheme } from './hooks/useTheme';
import {
  computeNetElapsedMs,
  computeRawElapsedMs,
  isSingleKeyShortcutsEnabled,
  registerAppVoiceUiHandlers,
  UNDO_WINDOW_MS,
  useStudyStore,
  type AppTabId,
} from './store/useStudyStore';
import {
  hasAndroidMicPermission,
  isAndroidNative,
  registerAndroidResumeListener,
  syncAndroidStatusBar,
  updateAndroidTimerNotification,
} from './services/androidBridge';
import { getPresenceMonitorService } from './services/presenceService';
import { getHybridVoiceController } from './services/hybridVoiceController';
import {
  checkForUpdates,
  installReadyUpdate,
  subscribeUpdateEvents,
  type UpdatePlatform,
} from './services/updateService';
import { formatClock, formatMinutesRounded } from './utils/formatTime';
import { MICRO_BREAK_CUES } from './utils/microBreaks';
import {
  computeBreakElapsedSeconds,
  computeBreakRemainingSeconds,
  computePomodoroDisplay,
} from './utils/pomodoro';
import { splitInkClock, splitInkClockSeconds } from './utils/inkClock';
import Stopwatch from './Stopwatch';
import History from './History';
import Stats from './Stats';
import Settings from './Settings';
import ToastContainer, { showToast } from './Components/Toast';
import MicroBreakPrompt from './Components/MicroBreakPrompt';
import IdleNudgePrompt from './Components/IdleNudgePrompt';
import type { MiniNudgeStatePayload } from './types/global';
import {
  IconBarChart,
  IconClock,
  IconEye,
  IconHistory,
  IconMaximize,
  IconMinimize,
  IconSettings,
  IconX,
} from './Components/icons';
import './App.css';

interface ReadyUpdateBanner {
  version: string;
  platform: UpdatePlatform;
}

type InkDocumentState =
  | 'ready'
  | 'focusing'
  | 'paused'
  | 'overtime'
  | 'block-complete'
  | 'break'
  | 'break-paused'
  | 'break-over';

function computeDocumentState(nowMs: number): InkDocumentState {
  const st = useStudyStore.getState();
  const timer = st.activeTimer;
  const brk = st.activeBreak;

  if (brk.status !== 'idle') {
    const elapsedSec = computeBreakElapsedSeconds(brk, nowMs);
    if (elapsedSec > brk.targetSeconds && brk.targetSeconds > 0) {
      return 'break-over';
    }
    if (brk.status === 'paused') return 'break-paused';
    return 'break';
  }

  if (timer.status === 'idle') return 'ready';

  if (st.timerMode === 'pomodoro') {
    const elapsedMs = computeNetElapsedMs(timer, nowMs);
    const disp = computePomodoroDisplay(
      elapsedMs,
      st.pomodoroConfig.focusMinutes,
      st.pomodoroConfig.flowOvertimeEnabled,
    );
    if (disp.phase === 'overtime') return 'overtime';
    if (!st.pomodoroConfig.flowOvertimeEnabled && elapsedMs >= disp.targetMs) {
      return 'block-complete';
    }
  }

  return timer.status === 'paused' ? 'paused' : 'focusing';
}

const MastheadLiveClock: React.FC = () => {
  const activeTimer = useStudyStore((s) => s.activeTimer);
  const activeBreak = useStudyStore((s) => s.activeBreak);
  const timerMode = useStudyStore((s) => s.timerMode);
  const focusMinutes = useStudyStore((s) => s.pomodoroConfig.focusMinutes);
  const flowOvertimeEnabled = useStudyStore(
    (s) => s.pomodoroConfig.flowOvertimeEnabled,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isRunning =
    activeTimer.status === 'running' || activeBreak.status === 'running';

  useEffect(() => {
    setNowMs(Date.now());
    if (!isRunning) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [isRunning, activeTimer.version, activeBreak.status]);

  if (activeBreak.status !== 'idle') {
    const rem = computeBreakRemainingSeconds(activeBreak, nowMs);
    const parts = splitInkClockSeconds(rem);
    return (
      <span className="masthead-live-clock num">
        {parts.prefix}
        {parts.main}
        {parts.secs}
      </span>
    );
  }

  if (activeTimer.status === 'idle') return null;

  const elapsedMs = computeNetElapsedMs(activeTimer, nowMs);
  if (timerMode === 'pomodoro') {
    const disp = computePomodoroDisplay(
      elapsedMs,
      focusMinutes,
      flowOvertimeEnabled,
    );
    if (disp.phase === 'overtime') {
      const parts = splitInkClock(disp.overtimeMs, { plusPrefix: true });
      return (
        <span className="masthead-live-clock num">
          {parts.prefix}
          {parts.main}
          {parts.secs}
        </span>
      );
    }
    const parts = splitInkClock(disp.remainingMs);
    return (
      <span className="masthead-live-clock num">
        {parts.main}
        {parts.secs}
      </span>
    );
  }

  const parts = splitInkClock(elapsedMs);
  return (
    <span className="masthead-live-clock num">
      {parts.main}
      {parts.secs}
    </span>
  );
};

function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, setTheme } = useTheme();
  const closeDialogRef = useRef<HTMLDialogElement>(null);

  const activeTimer = useStudyStore((s) => s.activeTimer);
  const activeBreak = useStudyStore((s) => s.activeBreak);
  const timerMode = useStudyStore((s) => s.timerMode);
  const pomodoroConfig = useStudyStore((s) => s.pomodoroConfig);
  const pomodoroRoundsCompleted = useStudyStore(
    (s) => s.pomodoroRoundsCompleted,
  );
  const pomodoroToastNotice = useStudyStore((s) => s.pomodoroToastNotice);
  const flowmodoroSuggestion = useStudyStore((s) => s.flowmodoroSuggestion);
  const microBreakConfig = useStudyStore((s) => s.microBreakConfig);
  const microBreakRuntime = useStudyStore((s) => s.microBreakRuntime);

  const pauseBreak = useStudyStore((s) => s.pauseBreak);
  const resumeBreak = useStudyStore((s) => s.resumeBreak);
  const skipBreak = useStudyStore((s) => s.skipBreak);
  const saveAndTakeBreak = useStudyStore((s) => s.saveAndTakeBreak);
  const startBreak = useStudyStore((s) => s.startBreak);
  const dismissFlowmodoroSuggestion = useStudyStore(
    (s) => s.dismissFlowmodoroSuggestion,
  );
  const startMicroBreakNow = useStudyStore((s) => s.startMicroBreakNow);
  const postponeMicroBreak = useStudyStore((s) => s.postponeMicroBreak);
  const skipMicroBreak = useStudyStore((s) => s.skipMicroBreak);
  const tickFocusEngine = useStudyStore((s) => s.tickFocusEngine);
  const hydrate = useStudyStore((s) => s.hydrate);
  const refreshTodayBucket = useStudyStore((s) => s.refreshTodayBucket);
  const start = useStudyStore((s) => s.start);
  const pause = useStudyStore((s) => s.pause);
  const resume = useStudyStore((s) => s.resume);
  const subtractActiveTime = useStudyStore((s) => s.subtractActiveTime);
  const adjustActiveTimerByMs = useStudyStore((s) => s.adjustActiveTimerByMs);
  const saveAndReset = useStudyStore((s) => s.saveAndReset);
  const resetTimer = useStudyStore((s) => s.resetTimer);
  const restoreFromUndoVault = useStudyStore((s) => s.restoreFromUndoVault);
  const flushPendingSheetSyncs = useStudyStore(
    (s) => s.flushPendingSheetSyncs,
  );
  const connectCloudSync = useStudyStore((s) => s.connectCloudSync);
  const disconnectCloudSync = useStudyStore((s) => s.disconnectCloudSync);
  const toggleVoiceListening = useStudyStore((s) => s.toggleVoiceListening);
  const toggleVoiceWakeStage = useStudyStore((s) => s.toggleVoiceWakeStage);
  const stopVoiceListening = useStudyStore((s) => s.stopVoiceListening);
  const syncPresenceMonitoring = useStudyStore((s) => s.syncPresenceMonitoring);
  const setActiveNavTab = useStudyStore((s) => s.setActiveNavTab);
  const zenMode = useStudyStore((s) => s.zenMode);
  const setZenMode = useStudyStore((s) => s.setZenMode);

  const settings = useStudyStore((s) => s.settings);
  const presenceStatus = useStudyStore((s) => s.presenceStatus);
  const presenceModelStatus = useStudyStore((s) => s.presenceModelStatus);
  const lastVoiceToast = useStudyStore((s) => s.lastVoiceToast);
  const voiceError = useStudyStore((s) => s.voiceError);
  const voiceWakeStage = useStudyStore((s) => s.voiceWakeStage);
  const voiceStatus = useStudyStore((s) => s.voiceStatus);
  const hybridVoiceState = useStudyStore((s) => s.hybridVoiceState);
  const voicePartialTranscript = useStudyStore(
    (s) => s.voicePartialTranscript,
  );
  const lastVoiceTranscript = useStudyStore((s) => s.lastVoiceTranscript);
  const lastVoiceTranscriptAt = useStudyStore((s) => s.lastVoiceTranscriptAt);
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);
  const undoVault = useStudyStore((s) => s.undoVault);

  const themeRef = useRef(theme);
  themeRef.current = theme;

  const [mainNudgeState, setMainNudgeState] =
    useState<MiniNudgeStatePayload | null>(null);
  const mainNudgeSnoozeOpenRef = useRef(false);
  const mainNudgeHoveredRef = useRef(false);
  const mainNudgeShownAtRef = useRef(0);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return;

    const applyPayload = (payload: MiniNudgeStatePayload | null | undefined) => {
      if (payload?.active) {
        mainNudgeShownAtRef.current = payload.activatedAtMs || Date.now();
        setMainNudgeState(payload);
      } else {
        mainNudgeSnoozeOpenRef.current = false;
        mainNudgeHoveredRef.current = false;
        setMainNudgeState(null);
      }
    };

    const unsub = api.onMainNudgeState?.(applyPayload);
    void api.getMainNudgeState?.().then(applyPayload);
    return () => {
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (!mainNudgeState?.active) return;
    const handleOutsideActivity = (ev: Event) => {
      if (mainNudgeSnoozeOpenRef.current || mainNudgeHoveredRef.current) {
        return;
      }
      if (Date.now() - mainNudgeShownAtRef.current < 3000) {
        return;
      }
      const target = ev.target;
      if (
        target instanceof Element &&
        target.closest('[data-idle-nudge-card="true"]')
      ) {
        return;
      }
      void window.electronAPI?.dismissIdleNudge?.('ignored');
    };
    window.addEventListener('pointerdown', handleOutsideActivity, true);
    window.addEventListener('keydown', handleOutsideActivity, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutsideActivity, true);
      window.removeEventListener('keydown', handleOutsideActivity, true);
    };
  }, [mainNudgeState?.active]);

  const isFocusRoute =
    location.pathname === '/' ||
    location.pathname.startsWith('/focus') ||
    location.pathname.startsWith('/stopwatch');

  useEffect(() => {
    const p = location.pathname;
    const mapped: AppTabId = p.startsWith('/history')
      ? 'history'
      : p.startsWith('/analytics') || p.startsWith('/stats')
        ? 'analytics'
        : p.startsWith('/settings')
          ? 'settings'
          : 'focus';
    setActiveNavTab(mapped);
    if (mapped !== 'focus' && useStudyStore.getState().zenMode) {
      setZenMode(false);
    }
  }, [location.pathname, setActiveNavTab, setZenMode]);

  useEffect(() => {
    registerAppVoiceUiHandlers({
      navigateTo: (target, settingsTab) => {
        const route =
          target === 'history'
            ? '/history'
            : target === 'analytics'
              ? '/analytics'
              : target === 'settings'
                ? settingsTab
                  ? `/settings?tab=${settingsTab}`
                  : '/settings'
                : '/focus';
        navigate(route);
      },
      applyTheme: (requested) => {
        const resolved =
          requested === 'toggle'
            ? themeRef.current === 'dark'
              ? 'light'
              : 'dark'
            : requested;
        setTheme(resolved);
        return resolved;
      },
    });
    return () => {
      registerAppVoiceUiHandlers(null);
    };
  }, [navigate, setTheme]);

  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [readyUpdate, setReadyUpdate] = useState<ReadyUpdateBanner | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
  const [heardPopoverText, setHeardPopoverText] = useState<string | null>(null);
  const [zenControlsFaded, setZenControlsFaded] = useState(false);
  const [awakeProgress, setAwakeProgress] = useState<number | null>(null);
  const awakeStartedAtRef = useRef<number | null>(null);

  const activeTimerRef = useRef(activeTimer);
  activeTimerRef.current = activeTimer;
  const activeBreakRef = useRef(activeBreak);
  activeBreakRef.current = activeBreak;
  const timerModeRef = useRef(timerMode);
  timerModeRef.current = timerMode;
  const pomodoroConfigRef = useRef(pomodoroConfig);
  pomodoroConfigRef.current = pomodoroConfig;
  const pomodoroRoundsRef = useRef(pomodoroRoundsCompleted);
  pomodoroRoundsRef.current = pomodoroRoundsCompleted;
  const voiceWakeStageRef = useRef(voiceWakeStage);
  voiceWakeStageRef.current = voiceWakeStage;
  const voiceStatusRef = useRef(voiceStatus);
  voiceStatusRef.current = voiceStatus;
  const voiceFeedbackRef = useRef<string | null>(null);
  voiceFeedbackRef.current =
    voicePartialTranscript || lastVoiceAction || null;

  // Floating 5s "Heard:" notice on final/partial voice transcript
  useEffect(() => {
    const text = (voicePartialTranscript || lastVoiceTranscript || '').trim();
    if (!text) {
      setHeardPopoverText(null);
      return;
    }
    setHeardPopoverText(text);
    const id = window.setTimeout(() => {
      setHeardPopoverText(null);
    }, 5000);
    return () => window.clearTimeout(id);
  }, [voicePartialTranscript, lastVoiceTranscript, lastVoiceTranscriptAt]);

  // Awake window countdown underline in masthead
  useEffect(() => {
    if (voiceStatus !== 'listening' || voiceWakeStage !== 'awake') {
      awakeStartedAtRef.current = null;
      setAwakeProgress(null);
      return;
    }
    const rawSec = Number(settings.voice_awake_seconds || '60');
    const totalMs =
      rawSec === 0 ? 0 : [30, 60, 180].includes(rawSec) ? rawSec * 1000 : 60_000;
    if (totalMs <= 0) {
      setAwakeProgress(1);
      return;
    }
    awakeStartedAtRef.current = Date.now();
    setAwakeProgress(1);
    const id = window.setInterval(() => {
      if (!awakeStartedAtRef.current) return;
      const elapsed = Date.now() - awakeStartedAtRef.current;
      const frac = Math.max(0, Math.min(1, 1 - elapsed / totalMs));
      setAwakeProgress(frac);
    }, 250);
    return () => window.clearInterval(id);
  }, [
    voiceStatus,
    voiceWakeStage,
    settings.voice_awake_seconds,
    lastVoiceTranscriptAt,
    lastVoiceAction,
  ]);

  // Zen mode 3s inactivity fade
  useEffect(() => {
    if (!zenMode) {
      setZenControlsFaded(false);
      return;
    }
    let fadeTimer: number | null = null;
    const armFade = () => {
      setZenControlsFaded(false);
      if (fadeTimer !== null) window.clearTimeout(fadeTimer);
      fadeTimer = window.setTimeout(() => setZenControlsFaded(true), 3000);
    };
    armFade();
    window.addEventListener('mousemove', armFade, { passive: true });
    window.addEventListener('keydown', armFade);
    return () => {
      if (fadeTimer !== null) window.clearTimeout(fadeTimer);
      window.removeEventListener('mousemove', armFade);
      window.removeEventListener('keydown', armFade);
    };
  }, [zenMode]);

  // Sync native <dialog> visibility for Close Confirmation
  useEffect(() => {
    const dlg = closeDialogRef.current;
    if (!dlg) return;
    if (showCloseDialog) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [showCloseDialog]);

  // Hydrate SQLite / fallback state on mount and start configured sync clients
  useEffect(() => {
    let active = true;
    void hydrate().then(() => {
      if (!active) return;
      const st = useStudyStore.getState();
      const hasUrl = Boolean((st.settings.sheets_webhook_url || '').trim());
      if (
        hasUrl &&
        st.pendingSheetDates.length > 0 &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void st.flushPendingSheetSyncs();
      }
      if (
        st.settings.firebase_sync_enabled === 'true' &&
        st.settings.firebase_config_json &&
        st.settings.firebase_room_id
      ) {
        void st.connectCloudSync();
      }

      const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
      if (api?.presenceGetModelStatus) {
        void st.refreshPresenceModelStatus();
      }
      if (api?.voiceGetAllModelStatuses || api?.voiceGetModelStatus) {
        void Promise.all([
          st.refreshVoiceModelStatus(),
          st.refreshHybridVoiceState(),
        ]).then(async ([modelStatus, hybridState]) => {
          if (!active) return;
          let hiddenVoice = false;
          if (api.appGetLaunchMode) {
            try {
              const mode = await api.appGetLaunchMode();
              hiddenVoice = Boolean(mode?.hidden ?? mode?.hiddenVoice);
            } catch {
              // ignore
            }
          }
          const latest = useStudyStore.getState();
          const hasAnyEngine =
            hybridState.geminiConfigured ||
            hybridState.whisperReady ||
            hybridState.voskReady ||
            Boolean(modelStatus?.ready);
          const hasVadOrLegacy =
            hybridState.sileroReady ||
            hybridState.voskReady ||
            Boolean(modelStatus?.ready);
          const shouldAutoListen =
            hasAnyEngine &&
            hasVadOrLegacy &&
            (hiddenVoice || latest.settings.voice_auto_listen !== 'false');
          if (active && shouldAutoListen && latest.voiceStatus === 'off') {
            await latest.startVoiceListening();
          }
        });
      } else if (isAndroidNative() && st.settings.voice_auto_listen !== 'false') {
        void hasAndroidMicPermission().then(async (granted) => {
          if (!active || !granted) return;
          const latest = useStudyStore.getState();
          if (
            latest.voiceStatus === 'off' &&
            latest.settings.voice_auto_listen !== 'false'
          ) {
            await latest.startVoiceListening();
          }
        });
      }
    });
    return () => {
      active = false;
      void disconnectCloudSync();
      void stopVoiceListening();
      void getPresenceMonitorService().stop({ silentStatus: true });
    };
  }, [hydrate, connectCloudSync, disconnectCloudSync, stopVoiceListening]);

  // Camera Presence Auto-Pause Guard
  useEffect(() => {
    void syncPresenceMonitoring();
  }, [
    syncPresenceMonitoring,
    activeTimer.status,
    activeBreak.status,
    settings.presence_auto_pause_enabled,
    settings.presence_camera_device_id,
    settings.presence_grace_seconds,
    presenceModelStatus?.ready,
  ]);

  // Background Pomodoro, Break & Guided Micro-Break engine tick
  useEffect(() => {
    const needsTick =
      activeTimer.status === 'running' ||
      activeBreak.status === 'running' ||
      microBreakConfig.enabled;
    if (!needsTick) return;

    const intervalMs =
      activeTimer.status === 'running' || activeBreak.status === 'running'
        ? 500
        : 1000;
    const id = window.setInterval(() => {
      void tickFocusEngine(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [
    activeTimer.status,
    activeBreak.status,
    microBreakConfig.enabled,
    tickFocusEngine,
  ]);

  useEffect(() => {
    if (!pomodoroToastNotice) return;
    showToast(
      pomodoroToastNotice.message,
      pomodoroToastNotice.tone === 'warning'
        ? 'error'
        : pomodoroToastNotice.tone,
    );
  }, [pomodoroToastNotice]);

  // Midnight local-date rollover check
  useEffect(() => {
    const checkRollover = () => {
      refreshTodayBucket();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshTodayBucket();
      }
    };
    const timerId = window.setInterval(checkRollover, 30_000);
    window.addEventListener('focus', checkRollover);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timerId);
      window.removeEventListener('focus', checkRollover);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshTodayBucket]);

  // Global Ctrl+Shift+V voice toggle shortcut from Electron main
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onVoiceToggleRequest) return;

    api.onVoiceToggleRequest(() => {
      void toggleVoiceListening();
    });

    return () => {
      api.removeVoiceToggleRequestListener();
    };
  }, [toggleVoiceListening]);

  // Global & single-key keyboard shortcuts
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      const isTextEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);

      // Alt+B -> Send window behind on desktop
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === 'KeyB' || e.key.toLowerCase() === 'b')
      ) {
        if (isTextEditable) return;
        e.preventDefault();
        void window.electronAPI?.appSendWindowToBack?.();
        return;
      }

      // Escape exits Zen Mode when no modal/popover intercepted it
      if (e.key === 'Escape') {
        if (showCloseDialog) {
          setShowCloseDialog(false);
          return;
        }
        if (useStudyStore.getState().zenMode) {
          setZenMode(false);
        }
        return;
      }

      // Modifier shortcuts (Ctrl or Cmd)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        if (e.key === '1') {
          e.preventDefault();
          navigate('/focus');
          return;
        }
        if (e.key === '2') {
          e.preventDefault();
          navigate('/history');
          return;
        }
        if (e.key === '3') {
          e.preventDefault();
          navigate('/analytics');
          return;
        }
        if (e.key === '4') {
          e.preventDefault();
          navigate('/settings');
          return;
        }
        if (e.key.toLowerCase() === 'm') {
          if (window.electronAPI?.appSetMiniWindowMode) {
            e.preventDefault();
            void window.electronAPI.appSetMiniWindowMode(true);
          }
          return;
        }
        if (e.key.toLowerCase() === 's') {
          if (activeTimerRef.current.status !== 'idle') {
            e.preventDefault();
            void saveAndReset().then((saved) => {
              if (saved) {
                showToast(`Saved "${saved.name}"`, 'success', {
                  durationMs: UNDO_WINDOW_MS,
                  action: {
                    label: 'Undo',
                    onClick: () => {
                      void useStudyStore.getState().restoreFromUndoVault();
                    },
                  },
                });
              }
            });
          }
          return;
        }
        if (e.key.toLowerCase() === 'z' && !isTextEditable) {
          const st = useStudyStore.getState();
          if (st.lastDiscardUndo || st.undoVault.length > 0) {
            e.preventDefault();
            void st.restoreFromUndoVault().then((res) => {
              if (res.ok) {
                showToast('Restored from Undo Vault', 'success');
              }
            });
          }
          return;
        }
      }

      // Single-key shortcuts (only when enabled, outside inputs & dialogs)
      if (e.ctrlKey || e.metaKey || e.altKey || isTextEditable) return;
      if (target?.closest('dialog,[role="dialog"],[role="menu"]')) return;
      if (!isSingleKeyShortcutsEnabled(useStudyStore.getState().settings)) return;

      const isFocus =
        location.pathname === '/' ||
        location.pathname.startsWith('/focus') ||
        location.pathname.startsWith('/stopwatch');
      if (!isFocus) return;

      if (e.code === 'Space') {
        if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return;
        e.preventDefault();
        const st = useStudyStore.getState();
        if (st.activeBreak.status === 'running') {
          void st.pauseBreak();
        } else if (st.activeBreak.status === 'paused') {
          void st.resumeBreak();
        } else if (st.activeTimer.status === 'running') {
          void st.pause();
        } else if (st.activeTimer.status === 'paused') {
          void st.resume();
        } else {
          void st.start();
        }
        return;
      }

      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        setZenMode('toggle');
        return;
      }

      if (e.key.toLowerCase() === 't' && !e.shiftKey) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('lapwork:toggle-today-drawer'));
        return;
      }

      if (
        (e.key === '+' || e.key === '=') &&
        activeTimerRef.current.status !== 'idle'
      ) {
        e.preventDefault();
        void adjustActiveTimerByMs(5 * 60_000).then(() => {
          showToast('Added 5 min', 'info');
        });
        return;
      }

      if (
        (e.key === '-' || e.key === '_') &&
        activeTimerRef.current.status !== 'idle'
      ) {
        e.preventDefault();
        void adjustActiveTimerByMs(-5 * 60_000).then((res) => {
          if (res.deltaMs < 0) {
            showToast('Subtracted 5 min', 'info');
          }
        });
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [
    navigate,
    saveAndReset,
    setZenMode,
    adjustActiveTimerByMs,
    showCloseDialog,
    location.pathname,
  ]);

  // Nightly 23:55 IST / catch-up staging push toast
  useEffect(() => {
    const unsub = window.electronAPI?.onStagingStatusUpdated?.((ev) => {
      if (ev?.notify?.isAuto) {
        showToast(
          `GATE CSE Auto-Log synced · ${ev.notify.sessionsPushed} saved session${ev.notify.sessionsPushed === 1 ? '' : 's'} for ${ev.notify.date}`,
          'success',
        );
      }
    });
    return () => {
      unsub?.();
    };
  }, []);

  // Keep voice pipeline alive across Full / Mini / Taskbar / Tray window transitions
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onWindowVisibilityChanged) return;

    let delayedCheckTimer: number | null = null;
    const unsub = api.onWindowVisibilityChanged((ev) => {
      if (delayedCheckTimer !== null) {
        window.clearTimeout(delayedCheckTimer);
        delayedCheckTimer = null;
      }
      if (ev?.mode === 'tray') {
        const cur = useStudyStore.getState();
        if (cur.voiceStatus === 'listening' && cur.voiceWakeStage === 'awake') {
          void cur.sleepVoiceToStandby();
        }
      }
      void getHybridVoiceController().ensureAudioAlive();
      if (
        ev?.mode === 'mini' ||
        ev?.mode === 'taskbar' ||
        ev?.mode === 'tray'
      ) {
        delayedCheckTimer = window.setTimeout(() => {
          delayedCheckTimer = null;
          void getHybridVoiceController().ensureAudioAlive();
        }, 400);
      }
    });

    return () => {
      if (delayedCheckTimer !== null) {
        window.clearTimeout(delayedCheckTimer);
        delayedCheckTimer = null;
      }
      unsub?.();
    };
  }, []);

  // Surface executed voice action & voice errors cleanly as toasts
  useEffect(() => {
    if (!lastVoiceToast) return;
    const toastType =
      lastVoiceToast.tone === 'warning' ? 'error' : lastVoiceToast.tone;
    if (lastVoiceToast.hasUndoAction) {
      showToast(lastVoiceToast.message, toastType, {
        durationMs: UNDO_WINDOW_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            void useStudyStore
              .getState()
              .undoLastDiscard()
              .then((restored) => {
                if (restored) {
                  showToast('Restored session', 'success');
                }
              });
          },
        },
      });
      return;
    }
    showToast(lastVoiceToast.message, toastType);
  }, [lastVoiceToast]);

  useEffect(() => {
    if (!voiceError) return;
    showToast(voiceError, 'error');
  }, [voiceError]);

  // Retry pending Google Sheets syncs on network reconnect & every 5 minutes
  useEffect(() => {
    const maybeFlush = () => {
      const st = useStudyStore.getState();
      const hasUrl = Boolean((st.settings.sheets_webhook_url || '').trim());
      const isOnline =
        typeof navigator === 'undefined' || navigator.onLine !== false;
      if (hasUrl && isOnline && st.pendingSheetDates.length > 0) {
        void flushPendingSheetSyncs();
      }
    };

    window.addEventListener('online', maybeFlush);
    const intervalId = window.setInterval(maybeFlush, 5 * 60 * 1000);
    return () => {
      window.removeEventListener('online', maybeFlush);
      window.clearInterval(intervalId);
    };
  }, [flushPendingSheetSyncs]);

  // Reflect Ink & Rule state token on documentElement & Android native chrome
  useEffect(() => {
    const syncStateAttr = () => {
      document.documentElement.dataset.state = computeDocumentState(Date.now());
    };
    syncStateAttr();
    if (activeTimer.status !== 'running' && activeBreak.status !== 'running') {
      return;
    }
    const id = window.setInterval(syncStateAttr, 500);
    return () => window.clearInterval(id);
  }, [
    activeTimer.status,
    activeTimer.version,
    activeBreak.status,
    activeBreak.targetSeconds,
    timerMode,
    pomodoroConfig.focusMinutes,
    pomodoroConfig.flowOvertimeEnabled,
  ]);

  useEffect(() => {
    void syncAndroidStatusBar(theme);
  }, [theme]);

  useEffect(() => {
    if (!isAndroidNative()) return;
    void updateAndroidTimerNotification({
      status: activeTimer.status,
      lectureName: activeTimer.lectureName,
      subject: activeTimer.subject,
      startedAtEpochMs: activeTimer.startedAtEpochMs,
      accumulatedMs: activeTimer.accumulatedMs,
    });
  }, [
    activeTimer.status,
    activeTimer.lectureName,
    activeTimer.subject,
    activeTimer.startedAtEpochMs,
    activeTimer.accumulatedMs,
    activeTimer.version,
  ]);

  useEffect(() => {
    if (!isAndroidNative()) return;
    return registerAndroidResumeListener(() => {
      const st = useStudyStore.getState();
      const hasSheetsUrl = Boolean((st.settings.sheets_webhook_url || '').trim());
      if (
        hasSheetsUrl &&
        st.pendingSheetDates.length > 0 &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void st.flushPendingSheetSyncs();
      }
      if (
        st.settings.firebase_sync_enabled === 'true' &&
        st.cloudSyncStatus !== 'connected' &&
        st.cloudSyncStatus !== 'connecting'
      ) {
        void st.connectCloudSync();
      }
      if (
        st.settings.voice_auto_listen !== 'false' &&
        st.voiceStatus === 'off'
      ) {
        window.setTimeout(() => {
          void hasAndroidMicPermission().then((granted) => {
            if (!granted) return;
            const latest = useStudyStore.getState();
            if (
              latest.voiceStatus === 'off' &&
              latest.settings.voice_auto_listen !== 'false'
            ) {
              void latest.startVoiceListening();
            }
          });
        }, 250);
      }
    });
  }, []);

  // Windows sleep / lid-close / unlock-screen voice recovery
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onPowerResume) return;

    let settleTimer: number | null = null;
    const unsubscribe = api.onPowerResume(() => {
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        void (async () => {
          const st = useStudyStore.getState();
          if (st.settings.voice_auto_listen === 'false') return;
          const [status, hybrid] = await Promise.all([
            st.voiceModelStatus
              ? Promise.resolve(st.voiceModelStatus)
              : st.refreshVoiceModelStatus(),
            st.refreshHybridVoiceState(),
          ]);
          const readyToListen =
            (hybrid.sileroReady || hybrid.voskReady || Boolean(status?.ready)) &&
            (hybrid.geminiConfigured ||
              hybrid.whisperReady ||
              hybrid.voskReady ||
              Boolean(status?.ready));
          if (readyToListen) {
            await useStudyStore.getState().startVoiceListening();
          }
        })();
      }, 1500);
    });

    return () => {
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      unsubscribe();
    };
  }, []);

  // Push timer snapshots to Electron main / mini-window on transitions and every 250ms while running
  useEffect(() => {
    const buildPayload = () => {
      const now = Date.now();
      const timer = activeTimerRef.current;
      const brk = activeBreakRef.current;
      const mode = timerModeRef.current;
      const cfg = pomodoroConfigRef.current;
      const st = useStudyStore.getState();
      const onBreak = brk.status !== 'idle';
      const elapsedMs = Math.round(computeNetElapsedMs(timer, now));
      const breakRemainingSec = onBreak
        ? computeBreakRemainingSeconds(brk, now)
        : 0;
      const targetMs = mode === 'pomodoro' ? cfg.focusMinutes * 60_000 : 0;
      let phase:
        | 'stopwatch'
        | 'pomodoro'
        | 'overtime'
        | 'block-complete'
        | 'break' = 'stopwatch';
      if (onBreak) {
        phase = 'break';
      } else if (mode === 'pomodoro') {
        const comp = computePomodoroDisplay(
          elapsedMs,
          cfg.focusMinutes,
          cfg.flowOvertimeEnabled,
        );
        phase =
          comp.phase === 'overtime'
            ? 'overtime'
            : !cfg.flowOvertimeEnabled &&
                timer.status !== 'idle' &&
                elapsedMs >= comp.targetMs
              ? 'block-complete'
              : 'pomodoro';
      }

      const mbCfg = st.microBreakConfig;
      const mbRun = st.microBreakRuntime;
      const microBreak =
        mbCfg.enabled && mbRun.promptPhase !== 'none'
          ? {
              phase: mbRun.promptPhase,
              cue: MICRO_BREAK_CUES[
                Math.abs(mbRun.cueIndex) % MICRO_BREAK_CUES.length
              ],
              durationSeconds: mbCfg.durationSeconds,
              remainingSeconds:
                mbRun.promptPhase === 'resting' && mbRun.restStartedAtEpochMs
                  ? Math.max(
                      0,
                      Math.ceil(
                        (mbCfg.durationSeconds * 1000 -
                          (now - mbRun.restStartedAtEpochMs)) /
                          1000,
                      ),
                    )
                  : mbCfg.durationSeconds,
            }
          : null;

      const latestUndo = st.undoVault[0];
      const undoHint =
        latestUndo && now - latestUndo.createdAt < UNDO_WINDOW_MS
          ? {
              kind: latestUndo.kind,
              expiresAtMs: latestUndo.createdAt + UNDO_WINDOW_MS,
            }
          : null;

      return {
        status: onBreak ? brk.status : timer.status,
        elapsedMs,
        lectureName: timer.lectureName,
        subject: timer.subject,
        chapter: timer.chapter ?? null,
        subtractedMs: timer.subtractedMs,
        voiceWakeStage: voiceWakeStageRef.current,
        voiceStatus: voiceStatusRef.current,
        voiceFeedback: voiceFeedbackRef.current,
        presenceMonitoring:
          st.presenceStatus === 'watching' ||
          st.presenceStatus === 'paused_away',
        mode,
        phase,
        targetMs,
        round: pomodoroRoundsRef.current + 1,
        roundsBeforeLong: cfg.roundsBeforeLong,
        breakRemainingSec,
        onBreak,
        microBreak,
        flowOfferMinutes: st.flowmodoroSuggestion?.breakMinutes ?? null,
        undoHint,
      };
    };

    let lastIdleMiniPayloadSig = '';

    const pushSnapshot = () => {
      const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
      if (!api?.updateRunningState) return;
      const payload = buildPayload();
      if (activeTimer.status !== 'running' && activeBreak.status !== 'running') {
        const sig = JSON.stringify(payload);
        if (lastIdleMiniPayloadSig === sig) {
          return;
        }
        lastIdleMiniPayloadSig = sig;
      } else {
        lastIdleMiniPayloadSig = '';
      }
      api.updateRunningState(payload);
    };

    pushSnapshot();

    if (activeTimer.status !== 'running' && activeBreak.status !== 'running') {
      return;
    }
    const intervalId = window.setInterval(pushSnapshot, 250);
    return () => window.clearInterval(intervalId);
  }, [
    activeTimer.status,
    activeTimer.version,
    activeTimer.lectureName,
    activeTimer.subject,
    activeTimer.chapter,
    activeTimer.subtractedMs,
    activeTimer.accumulatedMs,
    activeTimer.startedAtEpochMs,
    activeBreak.status,
    activeBreak.targetSeconds,
    activeBreak.startedAtEpochMs,
    activeBreak.accumulatedSeconds,
    timerMode,
    pomodoroConfig.focusMinutes,
    pomodoroConfig.roundsBeforeLong,
    pomodoroConfig.flowOvertimeEnabled,
    pomodoroRoundsCompleted,
    microBreakConfig.enabled,
    microBreakConfig.durationSeconds,
    microBreakRuntime.promptPhase,
    microBreakRuntime.cueIndex,
    microBreakRuntime.restStartedAtEpochMs,
    flowmodoroSuggestion,
    undoVault,
    voiceWakeStage,
    voiceStatus,
    voicePartialTranscript,
    lastVoiceAction,
  ]);

  // Respond immediately when mini-window requests initial state
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onGetStopwatchState) return;

    const handleStateRequest = () => {
      const now = Date.now();
      const timer = activeTimerRef.current;
      const brk = activeBreakRef.current;
      const mode = timerModeRef.current;
      const cfg = pomodoroConfigRef.current;
      const st = useStudyStore.getState();
      const onBreak = brk.status !== 'idle';
      const elapsedMs = Math.round(computeNetElapsedMs(timer, now));
      const targetMs = mode === 'pomodoro' ? cfg.focusMinutes * 60_000 : 0;
      const breakRemainingSec = onBreak
        ? computeBreakRemainingSeconds(brk, now)
        : 0;
      const phase:
        | 'stopwatch'
        | 'pomodoro'
        | 'overtime'
        | 'block-complete'
        | 'break' = onBreak
        ? 'break'
        : mode === 'pomodoro'
          ? (() => {
              const comp = computePomodoroDisplay(
                elapsedMs,
                cfg.focusMinutes,
                cfg.flowOvertimeEnabled,
              );
              return comp.phase === 'overtime'
                ? 'overtime'
                : !cfg.flowOvertimeEnabled &&
                    timer.status !== 'idle' &&
                    elapsedMs >= comp.targetMs
                  ? 'block-complete'
                  : 'pomodoro';
            })()
          : 'stopwatch';

      api.updateRunningState({
        status: onBreak ? brk.status : timer.status,
        elapsedMs,
        lectureName: timer.lectureName,
        subject: timer.subject,
        chapter: timer.chapter ?? null,
        subtractedMs: timer.subtractedMs,
        voiceWakeStage: voiceWakeStageRef.current,
        voiceStatus: voiceStatusRef.current,
        voiceFeedback: voiceFeedbackRef.current,
        presenceMonitoring:
          st.presenceStatus === 'watching' ||
          st.presenceStatus === 'paused_away',
        mode,
        phase,
        targetMs,
        round: pomodoroRoundsRef.current + 1,
        roundsBeforeLong: cfg.roundsBeforeLong,
        breakRemainingSec,
        onBreak,
        flowOfferMinutes: st.flowmodoroSuggestion?.breakMinutes ?? null,
      });
    };

    api.onGetStopwatchState(handleStateRequest);
    return () => {
      api.removeGetStopwatchStateListener();
    };
  }, []);

  // Silent background auto-updater events (Windows + Android): show notice ONLY when ready
  useEffect(() => {
    const unsubscribe = subscribeUpdateEvents((snapshot) => {
      if (snapshot.status === 'ready' && snapshot.version) {
        setReadyUpdate({
          version: snapshot.version,
          platform: snapshot.platform,
        });
      }
    });

    if (!isAndroidNative()) {
      return unsubscribe;
    }

    const startupTimer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, 5000);

    const intervalId = window.setInterval(
      () => {
        void checkForUpdates(false);
      },
      4 * 60 * 60 * 1000,
    );

    return () => {
      unsubscribe();
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
    };
  }, []);

  // Electron before-close prompt
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onBeforeClose) return;

    api.onBeforeClose(() => {
      const timer = activeTimerRef.current;
      const rawMs = computeRawElapsedMs(timer, Date.now());
      if (timer.status !== 'idle' || rawMs >= 1000) {
        setShowCloseDialog(true);
      } else {
        void api.confirmQuit();
      }
    });

    return () => {
      api.removeBeforeCloseListener();
    };
  }, []);

  // Electron tray & mini-window command handler
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.onGlobalShortcut) return;

    const handleCommand = async (key: string) => {
      const timer = activeTimerRef.current;
      const brk = activeBreakRef.current;
      switch (key) {
        case 'toggle':
        case 'space':
          if (brk.status === 'running') {
            await pauseBreak();
          } else if (brk.status === 'paused') {
            await resumeBreak();
          } else if (timer.status === 'running') {
            await pause();
          } else if (timer.status === 'paused') {
            await resume();
          } else {
            await start();
          }
          break;
        case 'start':
          await start();
          break;
        case 'pause':
          await pause();
          break;
        case 'skip-break':
          await skipBreak();
          break;
        case 'take-break': {
          const res = await saveAndTakeBreak();
          if (res.session) {
            showToast(`Saved "${res.session.name}"`, 'success');
          }
          break;
        }
        case 'micro-start':
          startMicroBreakNow();
          break;
        case 'micro-postpone':
          postponeMicroBreak(5);
          break;
        case 'micro-skip':
          skipMicroBreak();
          break;
        case 'flow-break': {
          const suggestion = useStudyStore.getState().flowmodoroSuggestion;
          if (suggestion) {
            dismissFlowmodoroSuggestion();
            await startBreak(suggestion.breakMinutes, 'short');
          }
          break;
        }
        case 'flow-dismiss':
          dismissFlowmodoroSuggestion();
          break;
        case 'mini-undo': {
          const res = await restoreFromUndoVault();
          if (res.ok) {
            showToast('Restored from Undo Vault', 'success');
          }
          break;
        }
        case 'subtract-15': {
          if (timer.status === 'idle') return;
          const res = await subtractActiveTime(15);
          if (res.deductedMs > 0) {
            showToast(
              `Subtracted ${formatMinutesRounded(res.deductedMs)} · Remaining ${formatClock(res.remainingMs)}`,
              'info',
            );
          } else {
            showToast('No elapsed time left to subtract', 'info');
          }
          break;
        }
        case 'save':
        case 'ctrl+s': {
          const saved = await saveAndReset();
          if (saved) {
            showToast(`Saved "${saved.name}"`, 'success');
          } else {
            showToast('Track at least 1 second before saving', 'error');
          }
          break;
        }
        default:
          break;
      }
    };

    api.onGlobalShortcut((key) => {
      void handleCommand(key);
    });

    return () => {
      api.removeGlobalShortcutListener();
    };
  }, [
    start,
    pause,
    resume,
    pauseBreak,
    resumeBreak,
    skipBreak,
    saveAndTakeBreak,
    startBreak,
    dismissFlowmodoroSuggestion,
    startMicroBreakNow,
    postponeMicroBreak,
    skipMicroBreak,
    restoreFromUndoVault,
    subtractActiveTime,
    saveAndReset,
  ]);

  const rawCloseMs = computeRawElapsedMs(activeTimer, Date.now());
  const canSaveOnClose = rawCloseMs >= 1000;

  const voiceLabel = useMemo(() => {
    const isOfflineEngine =
      hybridVoiceState.activeBackend === 'offline-whisper' ||
      hybridVoiceState.activeBackend === 'offline-vosk';
    const prefix = isOfflineEngine ? 'Local' : 'AI';
    if (voiceStatus === 'listening') {
      return voiceWakeStage === 'awake' ? `${prefix} · Awake` : `${prefix} · Standby`;
    }
    if (voiceStatus === 'starting') return 'Voice starting';
    if (voiceStatus === 'error') return 'Voice error';
    return 'Voice off';
  }, [voiceStatus, voiceWakeStage, hybridVoiceState.activeBackend]);

  const voiceDotClass =
    voiceStatus === 'listening'
      ? voiceWakeStage === 'awake'
        ? 'awake'
        : hybridVoiceState.activeBackend === 'offline-whisper' ||
            hybridVoiceState.activeBackend === 'offline-vosk'
          ? 'offline'
          : 'standby'
      : voiceStatus === 'error'
        ? 'error'
        : voiceStatus === 'starting'
          ? 'starting'
          : 'standby';

  const cameraMonitoringActive =
    presenceStatus === 'watching' || presenceStatus === 'paused_away';

  const mobilePageTitle = location.pathname.startsWith('/history')
    ? 'History'
    : location.pathname.startsWith('/analytics') || location.pathname.startsWith('/stats')
      ? 'Progress'
      : location.pathname.startsWith('/settings')
        ? 'Settings'
        : 'Lapwork';

  return (
    <div className={`app-shell ${zenMode ? 'is-zen' : ''}`}>
      {/* Desktop 48px Integrated Masthead */}
      <div className="masthead-drag-strip" aria-hidden="true" />
      <header className="masthead-inner">
        <div className="masthead-left">
          <NavLink to="/focus" className="masthead-wordmark">
            Lapwork
          </NavLink>

          <nav className="masthead-nav" aria-label="Primary navigation">
            <NavLink
              to="/focus"
              className={({ isActive }) =>
                `masthead-link ${isActive ? 'active' : ''}`
              }
            >
              <span>Focus</span>
              {!isFocusRoute && <MastheadLiveClock />}
            </NavLink>
            <NavLink
              to="/history"
              className={({ isActive }) =>
                `masthead-link ${isActive ? 'active' : ''}`
              }
            >
              History
            </NavLink>
            <NavLink
              to="/analytics"
              className={({ isActive }) =>
                `masthead-link ${isActive ? 'active' : ''}`
              }
            >
              Progress
            </NavLink>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `masthead-link ${isActive ? 'active' : ''}`
              }
            >
              Settings
            </NavLink>
          </nav>
        </div>

        <div className="masthead-right">
          {cameraMonitoringActive && (
            <button
              type="button"
              className="masthead-indicator"
              onClick={() => navigate('/settings?tab=focus-guard')}
              title="Presence guard active"
            >
              <IconEye size={14} />
              <span>{presenceStatus === 'paused_away' ? 'Away' : 'Watching'}</span>
            </button>
          )}

          <button
            type="button"
            className={`masthead-indicator ${voiceStatus === 'error' ? 'is-error' : ''}`}
            onClick={() => {
              if (voiceStatus === 'listening') {
                void toggleVoiceWakeStage();
              } else {
                void toggleVoiceListening();
              }
            }}
            title={
              voiceStatus === 'listening'
                ? 'Click to toggle Standby / Awake (Ctrl+Shift+V toggles mic)'
                : 'Click to start voice control (Ctrl+Shift+V)'
            }
          >
            <span className={`voice-dot ${voiceDotClass}`} aria-hidden="true" />
            <span>{voiceLabel}</span>
            {voiceStatus === 'listening' &&
              voiceWakeStage === 'awake' &&
              awakeProgress !== null && (
                <span
                  className="voice-awake-underline"
                  style={{ transform: `scaleX(${awakeProgress})` }}
                  aria-hidden="true"
                />
              )}
          </button>

          {heardPopoverText && (
            <div className="voice-heard-popover" role="status" aria-live="polite">
              Heard: {heardPopoverText}
            </div>
          )}

          {(isFocusRoute || zenMode) && (
            <button
              type="button"
              className={`zen-btn ${zenMode && zenControlsFaded ? 'is-faded' : ''}`}
              onClick={() => setZenMode('toggle')}
              aria-label={zenMode ? 'Exit Zen' : 'Enter Zen'}
            >
              {zenMode ? <IconMinimize size={14} /> : <IconMaximize size={14} />}
              <span>{zenMode ? 'Exit Zen' : 'Zen'}</span>
            </button>
          )}
        </div>
      </header>

      {/* Mobile Topbar (< 600px) */}
      <header className="mobile-topbar">
        <span className="mobile-topbar-title">{mobilePageTitle}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
          {cameraMonitoringActive && (
            <button
              type="button"
              className="masthead-indicator"
              onClick={() => navigate('/settings?tab=focus-guard')}
              aria-label="Presence guard status"
            >
              <IconEye size={15} />
            </button>
          )}
          <button
            type="button"
            className={`masthead-indicator ${voiceStatus === 'error' ? 'is-error' : ''}`}
            onClick={() => {
              if (voiceStatus === 'listening') {
                void toggleVoiceWakeStage();
              } else {
                void toggleVoiceListening();
              }
            }}
          >
            <span className={`voice-dot ${voiceDotClass}`} aria-hidden="true" />
            <span>{voiceLabel}</span>
          </button>
        </div>
      </header>

      {/* Quiet Ready-Update Floating Notice */}
      {readyUpdate && dismissedUpdateVersion !== readyUpdate.version && (
        <aside className="update-banner-float" role="status" aria-live="polite">
          <div>
            <strong>Lapwork v{readyUpdate.version} ready</strong>
            {readyUpdate.platform === 'windows' && (
              <span style={{ color: 'var(--ink-3)', marginLeft: 'var(--s-2)' }}>
                Installs on quit
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={async () => {
              const res = await installReadyUpdate();
              if (!res.ok && res.message) {
                showToast(res.message, 'info');
              }
            }}
          >
            Restart
          </button>
          <button
            type="button"
            className="btn-quiet btn-quiet-sm"
            aria-label="Dismiss update notification"
            onClick={() => setDismissedUpdateVersion(readyUpdate.version)}
          >
            <IconX size={14} />
          </button>
        </aside>
      )}

      <main>
        <Routes>
          <Route path="/" element={<Navigate to="/focus" replace />} />
          <Route path="/stopwatch" element={<Navigate to="/focus" replace />} />
          <Route path="/stats" element={<Navigate to="/analytics" replace />} />
          <Route path="/focus" element={<Stopwatch />} />
          <Route path="/history" element={<History />} />
          <Route path="/analytics" element={<Stats />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>

      {/* Mobile Bottom Nav Bar (< 600px) */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <NavLink
          to="/focus"
          className={({ isActive }) =>
            `mobile-nav-item ${isActive ? 'active' : ''}`
          }
        >
          <IconClock size={19} />
          <span>Focus</span>
        </NavLink>
        <NavLink
          to="/history"
          className={({ isActive }) =>
            `mobile-nav-item ${isActive ? 'active' : ''}`
          }
        >
          <IconHistory size={19} />
          <span>History</span>
        </NavLink>
        <NavLink
          to="/analytics"
          className={({ isActive }) =>
            `mobile-nav-item ${isActive ? 'active' : ''}`
          }
        >
          <IconBarChart size={19} />
          <span>Progress</span>
        </NavLink>
        <NavLink
          to="/settings"
          className={({ isActive }) =>
            `mobile-nav-item ${isActive ? 'active' : ''}`
          }
        >
          <IconSettings size={19} />
          <span>Settings</span>
        </NavLink>
      </nav>

      <MicroBreakPrompt />
      {mainNudgeState?.active &&
        !(typeof window !== 'undefined' && Boolean(window.electronAPI?.getNudgeState)) && (
        <IdleNudgePrompt
          variant="floating"
          idleMinutes={mainNudgeState.idleMinutes}
          onStartStudy={() => {
            void window.electronAPI?.dismissIdleNudge?.('acknowledged');
            void start();
          }}
          onDismiss={() => {
            void window.electronAPI?.dismissIdleNudge?.('acknowledged');
          }}
          onSnooze={(mins) => {
            mainNudgeSnoozeOpenRef.current = false;
            void window.electronAPI?.setIdleNudgeInteracting?.(false);
            void window.electronAPI?.snoozeIdleNudge?.(mins);
          }}
          onSnoozeOpenChange={(open) => {
            mainNudgeSnoozeOpenRef.current = open;
            void window.electronAPI?.setIdleNudgeInteracting?.(open);
          }}
          onHoverChange={(hovering) => {
            mainNudgeHoveredRef.current = hovering;
            void window.electronAPI?.setMainNudgeHover?.(hovering);
          }}
        />
      )}
      <ToastContainer />

      {/* Native Close Confirmation Dialog */}
      <dialog
        ref={closeDialogRef}
        className="ink-dialog"
        aria-labelledby="close-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          setShowCloseDialog(false);
        }}
        onClick={(e) => {
          if (e.target === closeDialogRef.current) setShowCloseDialog(false);
        }}
      >
        <div className="dialog-header">
          <h2 id="close-dialog-title" className="dialog-title">
            Active session in progress
          </h2>
          <button
            type="button"
            className="btn-quiet btn-quiet-sm"
            onClick={() => setShowCloseDialog(false)}
            aria-label="Cancel quit"
          >
            <IconX size={16} />
          </button>
        </div>

        <div className="dialog-body">
          <p style={{ color: 'var(--ink-2)' }}>
            {activeTimer.lectureName || 'Untitled session'} ·{' '}
            <span className="num">
              {formatClock(computeNetElapsedMs(activeTimer))}
            </span>
          </p>
          {!canSaveOnClose && (
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
              Track at least 1 second to save this session.
            </p>
          )}
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn-quiet btn-danger-text"
            onClick={async () => {
              await resetTimer();
              setShowCloseDialog(false);
              await window.electronAPI?.confirmQuit();
            }}
          >
            Discard & Quit
          </button>

          <div className="dialog-footer-right">
            <button
              type="button"
              className="btn-outline-sm"
              onClick={() => setShowCloseDialog(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary-sm"
              disabled={!canSaveOnClose}
              onClick={async () => {
                await saveAndReset();
                setShowCloseDialog(false);
                await window.electronAPI?.confirmQuit();
              }}
            >
              Save & Quit
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

export default App;
