import React, { useEffect, useRef, useState } from 'react';
import {
  Routes,
  Route,
  NavLink,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import logo from './assets/logo.png';
import { useTheme } from './hooks/useTheme';
import {
  computeNetElapsedMs,
  computeRawElapsedMs,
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
import {
  computeBreakRemainingSeconds,
  computePomodoroDisplay,
} from './utils/pomodoro';
import Stopwatch from './Stopwatch';
import History from './History';
import Stats from './Stats';
import Settings from './Settings';
import ThemeToggle from './Components/ThemeToggle';
import ToastContainer, { showToast } from './Components/Toast';
import MicroBreakPrompt from './Components/MicroBreakPrompt';
import {
  IconClock,
  IconHistory,
  IconBarChart,
  IconSettings,
  IconAlert,
  IconDownload,
  IconSave,
  IconTrash,
  IconX,
} from './Components/icons';
import './App.css';

interface ReadyUpdateBanner {
  version: string;
  platform: UpdatePlatform;
}

function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, setTheme, toggleTheme } = useTheme();
  const activeTimer = useStudyStore((s) => s.activeTimer);
  const activeBreak = useStudyStore((s) => s.activeBreak);
  const timerMode = useStudyStore((s) => s.timerMode);
  const pomodoroConfig = useStudyStore((s) => s.pomodoroConfig);
  const pomodoroRoundsCompleted = useStudyStore(
    (s) => s.pomodoroRoundsCompleted,
  );
  const pomodoroToastNotice = useStudyStore((s) => s.pomodoroToastNotice);
  const microBreakConfig = useStudyStore((s) => s.microBreakConfig);
  const pauseBreak = useStudyStore((s) => s.pauseBreak);
  const resumeBreak = useStudyStore((s) => s.resumeBreak);
  const tickFocusEngine = useStudyStore((s) => s.tickFocusEngine);
  const hydrate = useStudyStore((s) => s.hydrate);
  const refreshTodayBucket = useStudyStore((s) => s.refreshTodayBucket);
  const start = useStudyStore((s) => s.start);
  const pause = useStudyStore((s) => s.pause);
  const resume = useStudyStore((s) => s.resume);
  const subtractActiveTime = useStudyStore((s) => s.subtractActiveTime);
  const saveAndReset = useStudyStore((s) => s.saveAndReset);
  const resetTimer = useStudyStore((s) => s.resetTimer);
  const flushPendingSheetSyncs = useStudyStore(
    (s) => s.flushPendingSheetSyncs,
  );
  const connectCloudSync = useStudyStore((s) => s.connectCloudSync);
  const disconnectCloudSync = useStudyStore((s) => s.disconnectCloudSync);
  const toggleVoiceListening = useStudyStore((s) => s.toggleVoiceListening);
  const stopVoiceListening = useStudyStore((s) => s.stopVoiceListening);
  const syncPresenceMonitoring = useStudyStore((s) => s.syncPresenceMonitoring);
  const setActiveNavTab = useStudyStore((s) => s.setActiveNavTab);
  const settings = useStudyStore((s) => s.settings);
  const presenceModelStatus = useStudyStore((s) => s.presenceModelStatus);
  const lastVoiceToast = useStudyStore((s) => s.lastVoiceToast);
  const voiceError = useStudyStore((s) => s.voiceError);
  const voiceWakeStage = useStudyStore((s) => s.voiceWakeStage);
  const voiceStatus = useStudyStore((s) => s.voiceStatus);
  const voicePartialTranscript = useStudyStore(
    (s) => s.voicePartialTranscript,
  );
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);

  const themeRef = useRef(theme);
  themeRef.current = theme;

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
  }, [location.pathname, setActiveNavTab]);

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
              hiddenVoice = Boolean(mode?.hiddenVoice);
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

  // Camera Presence Auto-Pause Guard: active strictly when Windows Electron + enabled + model ready + focus running (never on break)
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

  // Background Pomodoro, Break & Guided Micro-Break engine tick (runs regardless of active tab)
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

  // Midnight local-date rollover check (30s interval + focus/visibility changes)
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

  // Desktop window send-to-back manual shortcut (Alt+B outside inputs)
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === 'KeyB' || e.key.toLowerCase() === 'b')
      ) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toUpperCase();
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        e.preventDefault();
        void window.electronAPI?.appSendWindowToBack?.();
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  // Subtle non-interrupting toast when nightly 23:55 IST / catch-up staging push completes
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

  // Retry pending Google Sheets syncs on network reconnect & every 5 minutes when pending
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

  // Reflect active timer status on documentElement and Android status bar / foreground notification
  useEffect(() => {
    document.documentElement.dataset.state = activeTimer.status;
  }, [activeTimer.status]);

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
      const onBreak = brk.status !== 'idle';
      const elapsedMs = Math.round(computeNetElapsedMs(timer, now));
      const breakRemainingSec = onBreak
        ? computeBreakRemainingSeconds(brk, now)
        : 0;
      const targetMs = mode === 'pomodoro' ? cfg.focusMinutes * 60_000 : 0;
      let phase: 'stopwatch' | 'pomodoro' | 'overtime' | 'break' = 'stopwatch';
      if (onBreak) {
        phase = 'break';
      } else if (mode === 'pomodoro') {
        const comp = computePomodoroDisplay(
          elapsedMs,
          cfg.focusMinutes,
          cfg.flowOvertimeEnabled,
        );
        phase = comp.phase === 'overtime' ? 'overtime' : 'pomodoro';
      }

      return {
        status: onBreak ? brk.status : timer.status,
        elapsedMs,
        lectureName: timer.lectureName,
        subject: timer.subject,
        subtractedMs: timer.subtractedMs,
        voiceWakeStage: voiceWakeStageRef.current,
        voiceStatus: voiceStatusRef.current,
        voiceFeedback: voiceFeedbackRef.current,
        mode,
        phase,
        targetMs,
        round: pomodoroRoundsRef.current + 1,
        roundsBeforeLong: cfg.roundsBeforeLong,
        breakRemainingSec,
        onBreak,
      };
    };

let lastIdleMiniPayloadSig = '';

    // Push live elapsed/paused snapshot to Electron Mini-Window overlay + dedup identical non-running pushes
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
      const onBreak = brk.status !== 'idle';
      const elapsedMs = Math.round(computeNetElapsedMs(timer, now));
      const targetMs = mode === 'pomodoro' ? cfg.focusMinutes * 60_000 : 0;
      const breakRemainingSec = onBreak
        ? computeBreakRemainingSeconds(brk, now)
        : 0;
      const phase: 'stopwatch' | 'pomodoro' | 'overtime' | 'break' = onBreak
        ? 'break'
        : mode === 'pomodoro'
          ? computePomodoroDisplay(
              elapsedMs,
              cfg.focusMinutes,
              cfg.flowOvertimeEnabled,
            ).phase === 'overtime'
            ? 'overtime'
            : 'pomodoro'
          : 'stopwatch';

      api.updateRunningState({
        status: onBreak ? brk.status : timer.status,
        elapsedMs,
        lectureName: timer.lectureName,
        subject: timer.subject,
        subtractedMs: timer.subtractedMs,
        voiceWakeStage: voiceWakeStageRef.current,
        voiceStatus: voiceStatusRef.current,
        voiceFeedback: voiceFeedbackRef.current,
        mode,
        phase,
        targetMs,
        round: pomodoroRoundsRef.current + 1,
        roundsBeforeLong: cfg.roundsBeforeLong,
        breakRemainingSec,
        onBreak,
      });
    };

    api.onGetStopwatchState(handleStateRequest);
    return () => {
      api.removeGetStopwatchStateListener();
    };
  }, []);

  // Silent background auto-updater events (Windows + Android): show UI ONLY when ready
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
  }, [start, pause, resume, subtractActiveTime, saveAndReset]);

  const rawCloseMs = computeRawElapsedMs(activeTimer, Date.now());
  const canSaveOnClose = rawCloseMs >= 1000;

  return (
    <div className="app-shell">
      {/* Desktop Left Rail / Mobile Bottom Bar */}
      <aside className="app-rail" aria-label="Primary navigation">
        <div className="rail-brand" title="lapwork — Studio Focus Clock">
          <img src={logo} alt="lapwork" className="rail-logo" />
        </div>

        <nav className="rail-nav">
          <NavLink
            to="/focus"
            className={({ isActive }) =>
              `rail-btn ${isActive ? 'active' : ''}`
            }
          >
            <IconClock size={19} />
            <span className="rail-label">Focus</span>
            <span className="rail-tooltip">Focus Clock</span>
          </NavLink>

          <NavLink
            to="/history"
            className={({ isActive }) =>
              `rail-btn ${isActive ? 'active' : ''}`
            }
          >
            <IconHistory size={19} />
            <span className="rail-label">History</span>
            <span className="rail-tooltip">History & Streaks</span>
          </NavLink>

          <NavLink
            to="/analytics"
            className={({ isActive }) =>
              `rail-btn ${isActive ? 'active' : ''}`
            }
          >
            <IconBarChart size={19} />
            <span className="rail-label">Analytics</span>
            <span className="rail-tooltip">Analytics</span>
          </NavLink>

          <NavLink
            to="/settings"
            className={({ isActive }) =>
              `rail-btn ${isActive ? 'active' : ''}`
            }
          >
            <IconSettings size={19} />
            <span className="rail-label">Settings</span>
            <span className="rail-tooltip">Settings</span>
          </NavLink>
        </nav>

        <div className="rail-footer">
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="app-viewport">
        {readyUpdate && dismissedUpdateVersion !== readyUpdate.version && (
          <aside className="update-ready-pill" role="status" aria-live="polite">
            <div className="update-ready-icon" aria-hidden="true">
              <IconDownload size={14} />
            </div>
            <div className="update-ready-copy">
              <strong className="update-ready-title">
                Lapwork v{readyUpdate.version} is ready
              </strong>
              {readyUpdate.platform === 'windows' && (
                <span className="update-ready-sub">
                  Installs automatically on quit
                </span>
              )}
            </div>
            <button
              type="button"
              className="btn btn-sm btn-running update-ready-cta"
              onClick={async () => {
                const res = await installReadyUpdate();
                if (!res.ok && res.message) {
                  showToast(res.message, 'info');
                }
              }}
            >
              {readyUpdate.platform === 'android'
                ? 'Install Update'
                : 'Restart to Update'}
            </button>
            <button
              type="button"
              className="update-ready-dismiss"
              aria-label="Dismiss update notification"
              onClick={() => setDismissedUpdateVersion(readyUpdate.version)}
            >
              <IconX size={13} />
            </button>
          </aside>
        )}

        <main className="app-main">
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
      </div>

      <MicroBreakPrompt />
      <ToastContainer />

      {/* Close Confirmation Modal */}
      {showCloseDialog && (
        <div
          className="modal-overlay"
          onClick={() => setShowCloseDialog(false)}
          role="dialog"
          aria-modal="true"
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <span className="modal-badge-warn">
                  <IconAlert size={16} />
                </span>
                <div>
                  <h2 className="modal-title">Active Focus Session</h2>
                  <p className="modal-subtitle">
                    {activeTimer.lectureName || 'Untitled Session'} ·{' '}
                    <span className="mono">{formatClock(computeNetElapsedMs(activeTimer))}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowCloseDialog(false)}
                aria-label="Cancel"
              >
                <IconX size={16} />
              </button>
            </div>

            {!canSaveOnClose && (
              <div className="modal-notice">
                Session is under 1 second — Save & Quit is disabled.
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-running"
                disabled={!canSaveOnClose}
                onClick={async () => {
                  await saveAndReset();
                  setShowCloseDialog(false);
                  await window.electronAPI?.confirmQuit();
                }}
              >
                <IconSave size={15} /> Save & Quit
              </button>

              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  await resetTimer();
                  setShowCloseDialog(false);
                  await window.electronAPI?.confirmQuit();
                }}
              >
                <IconTrash size={15} /> Discard & Quit
              </button>

              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowCloseDialog(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
