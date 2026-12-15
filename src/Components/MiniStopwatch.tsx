import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getSubjectMeta } from '../utils/subjects';
import { formatMmSs, computePomodoroDisplay } from '../utils/pomodoro';
import { splitInkClock, splitInkClockSeconds } from '../utils/inkClock';
import type {
  MiniDockStatePayload,
  MiniNudgeStatePayload,
  TimerSnapshotPayload,
} from '../types/global';
import IdleNudgePrompt from './IdleNudgePrompt';
import {
  IconEye,
  IconMaximize,
  IconMinus,
  IconPause,
  IconPlay,
  IconPushPin,
  IconX,
} from './icons';

type MiniDocState =
  | 'ready'
  | 'focusing'
  | 'paused'
  | 'overtime'
  | 'block-complete'
  | 'break'
  | 'break-paused'
  | 'break-over';

function resolveThemeFromStorage(): 'dark' | 'light' {
  try {
    const stored = localStorage.getItem('lapwork-theme');
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // ignore
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

function MiniStopwatch() {
  const [snapshot, setSnapshot] = useState<TimerSnapshotPayload>({
    status: 'idle',
    elapsedMs: 0,
    lectureName: '',
    subject: 'General',
    chapter: null,
    subtractedMs: 0,
    voiceWakeStage: 'off',
    voiceStatus: 'off',
    voiceFeedback: null,
    presenceMonitoring: false,
    receivedAt: Date.now(),
  });
  const [displayMs, setDisplayMs] = useState(0);
  const [breakRemainingSecLive, setBreakRemainingSecLive] = useState(0);
  const [voiceListening, setVoiceListening] = useState(false);
  const [nudgeState, setNudgeState] = useState<MiniNudgeStatePayload | null>(
    null,
  );
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [dockState, setDockState] = useState<MiniDockStatePayload>({
    mode: 'docked',
    edge: 'right',
    expanded: false,
    dockedY: null,
    floatBounds: null,
    promptActive: false,
  });

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const nudgeActiveRef = useRef(false);
  nudgeActiveRef.current = Boolean(nudgeState?.active);
  const microBreakActiveRef = useRef(false);
  microBreakActiveRef.current = Boolean(snapshot.microBreak);
  const snoozeOpenRef = useRef(false);
  snoozeOpenRef.current = snoozeOpen;
  const dockModeRef = useRef<'docked' | 'floating'>(dockState.mode);
  dockModeRef.current = dockState.mode;
  const dockExpandedRef = useRef(dockState.expanded);
  dockExpandedRef.current = dockState.expanded;
  const hoveredRef = useRef(false);
  const draggingRef = useRef(false);
  const lastRenderedSecRef = useRef<number | null>(null);
  const hoverExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveRetractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurRetractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);

  const clearDockTimers = () => {
    if (hoverExpandTimerRef.current !== null) {
      clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
    if (leaveRetractTimerRef.current !== null) {
      clearTimeout(leaveRetractTimerRef.current);
      leaveRetractTimerRef.current = null;
    }
    if (blurRetractTimerRef.current !== null) {
      clearTimeout(blurRetractTimerRef.current);
      blurRetractTimerRef.current = null;
    }
  };

  const restoreMainWindowCleanly = () => {
    clearDockTimers();
    void window.electronAPI?.restoreMainWindow?.();
  };

  const canAutoRetract = () =>
    dockModeRef.current === 'docked' &&
    !draggingRef.current &&
    !nudgeActiveRef.current &&
    !microBreakActiveRef.current &&
    !snoozeOpenRef.current;

  useEffect(() => {
    const syncTheme = () => {
      document.documentElement.dataset.theme = resolveThemeFromStorage();
    };
    syncTheme();
    window.addEventListener('storage', syncTheme);
    window.addEventListener('focus', syncTheme);

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) {
      return () => {
        window.removeEventListener('storage', syncTheme);
        window.removeEventListener('focus', syncTheme);
      };
    }

    api.onStopwatchStateUpdate((data) => {
      const next: TimerSnapshotPayload = {
        status: data?.status || 'idle',
        elapsedMs: Number.isFinite(data?.elapsedMs) ? data.elapsedMs : 0,
        lectureName: data?.lectureName || '',
        subject: data?.subject || 'General',
        chapter: data?.chapter ?? null,
        subtractedMs: Number.isFinite(data?.subtractedMs)
          ? data.subtractedMs
          : 0,
        voiceWakeStage:
          data?.voiceWakeStage === 'awake' || data?.voiceWakeStage === 'standby'
            ? data.voiceWakeStage
            : 'off',
        voiceStatus:
          data?.voiceStatus === 'starting' ||
          data?.voiceStatus === 'listening' ||
          data?.voiceStatus === 'error'
            ? data.voiceStatus
            : 'off',
        voiceFeedback:
          typeof data?.voiceFeedback === 'string' ? data.voiceFeedback : null,
        presenceMonitoring: Boolean(data?.presenceMonitoring),
        mode: data?.mode === 'pomodoro' ? 'pomodoro' : 'stopwatch',
        phase:
          data?.phase === 'pomodoro' ||
          data?.phase === 'overtime' ||
          data?.phase === 'block-complete' ||
          data?.phase === 'break'
            ? data.phase
            : 'stopwatch',
        targetMs: Number.isFinite(data?.targetMs) ? data.targetMs : 0,
        round: Number.isFinite(data?.round) ? data.round : 1,
        roundsBeforeLong: Number.isFinite(data?.roundsBeforeLong)
          ? data.roundsBeforeLong
          : 4,
        breakRemainingSec: Number.isFinite(data?.breakRemainingSec)
          ? data.breakRemainingSec
          : 0,
        onBreak: Boolean(data?.onBreak),
        microBreak: data?.microBreak ?? null,
        flowOfferMinutes:
          typeof data?.flowOfferMinutes === 'number'
            ? data.flowOfferMinutes
            : null,
        undoHint: data?.undoHint ?? null,
        receivedAt: data?.receivedAt || Date.now(),
      };
      setSnapshot(next);
      if (next.onBreak) {
        const rem = next.breakRemainingSec || 0;
        lastRenderedSecRef.current = rem;
        setBreakRemainingSecLive(rem);
        setDisplayMs(Math.max(0, rem * 1000));
      } else {
        lastRenderedSecRef.current = Math.floor(next.elapsedMs / 1000);
        setDisplayMs(next.elapsedMs);
      }
    });

    if (api.voiceStatus) {
      void api.voiceStatus().then((st) => {
        setVoiceListening(st?.status === 'listening');
      });
    }
    if (api.onVoiceEvent) {
      api.onVoiceEvent((ev) => {
        if (ev.type === 'status') {
          setVoiceListening(ev.status === 'listening');
        } else if (ev.type === 'error') {
          setVoiceListening(false);
        }
      });
    }

    let unsubDock: (() => void) | undefined;
    if (api.onMiniDockState) {
      unsubDock = api.onMiniDockState((nextDock) => {
        if (nextDock) {
          setDockState(nextDock);
        }
      });
    }
    if (api.getMiniDockState) {
      void api.getMiniDockState().then((initialDock) => {
        if (initialDock) {
          setDockState(initialDock);
        }
      });
    }

    let unsubNudge: (() => void) | undefined;
    if (api.onMiniNudgeState) {
      unsubNudge = api.onMiniNudgeState((payload) => {
        const active = Boolean(payload?.active);
        setNudgeState(active ? payload : null);
        if (!active) {
          setSnoozeOpen(false);
          void api.setIdleNudgeInteracting?.(false);
        }
      });
    }
    if (api.getMiniNudgeState) {
      void api.getMiniNudgeState().then((payload) => {
        if (payload?.active) {
          setNudgeState(payload);
        }
      });
    }

    const handleBlur = () => {
      if (!canAutoRetract() || hoveredRef.current) return;
      if (hoverExpandTimerRef.current !== null) {
        clearTimeout(hoverExpandTimerRef.current);
        hoverExpandTimerRef.current = null;
      }
      if (blurRetractTimerRef.current !== null) {
        clearTimeout(blurRetractTimerRef.current);
      }
      blurRetractTimerRef.current = setTimeout(() => {
        blurRetractTimerRef.current = null;
        if (canAutoRetract() && !hoveredRef.current) {
          void api.setMiniDockExpanded?.(false);
        }
      }, 500);
    };

    const handleFocus = () => {
      if (blurRetractTimerRef.current !== null) {
        clearTimeout(blurRetractTimerRef.current);
        blurRetractTimerRef.current = null;
      }
    };

    api.onWindowBlur?.(handleBlur);
    api.onWindowFocus?.(handleFocus);

    return () => {
      clearDockTimers();
      pointerCleanupRef.current?.();
      window.removeEventListener('storage', syncTheme);
      window.removeEventListener('focus', syncTheme);
      api.removeStopwatchStateListener();
      api.removeVoiceEventListener?.();
      api.removeWindowBlurListener?.();
      api.removeWindowFocusListener?.();
      unsubDock?.();
      unsubNudge?.();
    };
  }, []);

  // Whole-second ticker (updates React state only when displayed second changes)
  useEffect(() => {
    if (snapshot.onBreak) {
      const baseSec = snapshot.breakRemainingSec || 0;
      lastRenderedSecRef.current = baseSec;
      setBreakRemainingSecLive(baseSec);
      if (snapshot.status !== 'running') {
        setDisplayMs(Math.max(0, baseSec * 1000));
        return;
      }
      const id = setInterval(() => {
        const snap = snapshotRef.current;
        const elapsedDeltaSec = Math.floor(
          Math.max(0, Date.now() - (snap.receivedAt || Date.now())) / 1000,
        );
        const rem = (snap.breakRemainingSec || 0) - elapsedDeltaSec;
        if (lastRenderedSecRef.current === rem) return;
        lastRenderedSecRef.current = rem;
        setBreakRemainingSecLive(rem);
        setDisplayMs(Math.max(0, rem * 1000));
      }, 250);
      return () => clearInterval(id);
    }

    if (snapshot.status !== 'running') {
      lastRenderedSecRef.current = Math.floor(snapshot.elapsedMs / 1000);
      setDisplayMs(snapshot.elapsedMs);
      return;
    }

    const id = setInterval(() => {
      const snap = snapshotRef.current;
      const delta = Math.max(0, Date.now() - (snap.receivedAt || Date.now()));
      const nextMs = snap.elapsedMs + delta;
      const wholeSec = Math.floor(nextMs / 1000);
      if (lastRenderedSecRef.current === wholeSec) return;
      lastRenderedSecRef.current = wholeSec;
      setDisplayMs(nextMs);
    }, 250);
    return () => clearInterval(id);
  }, [
    snapshot.status,
    snapshot.elapsedMs,
    snapshot.receivedAt,
    snapshot.onBreak,
    snapshot.breakRemainingSec,
  ]);

  const hasPromptBanner = Boolean(nudgeState?.active || snapshot.microBreak);

  // Expand/shrink Mini height smoothly for Idle Nudge / Micro-Break
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return;
    if (snoozeOpen && nudgeState?.active) {
      void api.resizeMiniForPrompt?.(true, 108);
    } else if (nudgeState?.active) {
      void api.resizeMiniForPrompt?.(true, 76);
    } else if (snapshot.microBreak) {
      void api.resizeMiniForPrompt?.(true, 88);
    } else {
      void api.resizeMiniForPrompt?.(false, 76);
    }
  }, [hasPromptBanner, snoozeOpen, nudgeState?.active, snapshot.microBreak]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && nudgeActiveRef.current) {
        e.preventDefault();
        if (snoozeOpenRef.current) {
          setSnoozeOpen(false);
          void window.electronAPI?.setIdleNudgeInteracting?.(false);
        } else {
          void window.electronAPI?.dismissIdleNudge?.('acknowledged');
        }
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        window.electronAPI?.sendStopwatchCommand('toggle');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        window.electronAPI?.sendStopwatchCommand('save');
      } else if (e.code === 'KeyF' || e.code === 'Escape') {
        e.preventDefault();
        restoreMainWindowCleanly();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const isPomodoro = snapshot.mode === 'pomodoro' && (snapshot.targetMs || 0) > 0;
  const focusTargetMins = isPomodoro
    ? Math.max(1, Math.round((snapshot.targetMs || 0) / 60_000))
    : 0;
  const pomoDisp = isPomodoro
    ? computePomodoroDisplay(displayMs, focusTargetMins, snapshot.phase !== 'block-complete')
    : null;

  const isOvertime =
    !snapshot.onBreak &&
    (snapshot.phase === 'overtime' || pomoDisp?.phase === 'overtime');
  const isBlockComplete =
    !snapshot.onBreak &&
    (snapshot.phase === 'block-complete' ||
      (isPomodoro &&
        snapshot.status !== 'idle' &&
        (pomoDisp?.remainingMs ?? 1) === 0 &&
        !isOvertime));
  const isBreakOver = Boolean(snapshot.onBreak && breakRemainingSecLive < 0);

  const docState: MiniDocState = snapshot.onBreak
    ? isBreakOver
      ? 'break-over'
      : snapshot.status === 'paused'
        ? 'break-paused'
        : 'break'
    : snapshot.status === 'idle'
      ? 'ready'
      : isOvertime
        ? 'overtime'
        : isBlockComplete
          ? 'block-complete'
          : snapshot.status === 'paused'
            ? 'paused'
            : 'focusing';

  useEffect(() => {
    document.documentElement.dataset.state = docState;
  }, [docState]);

  const clockParts = useMemo(() => {
    if (snapshot.onBreak) {
      return splitInkClockSeconds(breakRemainingSecLive);
    }
    if (isPomodoro && snapshot.status !== 'idle' && pomoDisp) {
      if (pomoDisp.phase === 'overtime') {
        return splitInkClock(pomoDisp.overtimeMs, { plusPrefix: true });
      }
      return splitInkClock(pomoDisp.remainingMs);
    }
    if (isPomodoro && snapshot.status === 'idle') {
      return splitInkClockSeconds(focusTargetMins * 60);
    }
    return splitInkClock(displayMs);
  }, [
    snapshot.onBreak,
    snapshot.status,
    breakRemainingSecLive,
    isPomodoro,
    pomoDisp,
    focusTargetMins,
    displayMs,
  ]);

  const isVoiceAwake = snapshot.voiceWakeStage === 'awake';
  const showVoiceDot =
    isVoiceAwake ||
    snapshot.voiceStatus === 'listening' ||
    voiceListening ||
    snapshot.voiceWakeStage === 'standby';

  const statusWord = isVoiceAwake
    ? snapshot.voiceFeedback === 'Understanding...' ||
      snapshot.voiceFeedback === 'Transcribing offline...'
      ? 'Thinking…'
      : 'Awake'
    : docState === 'break'
      ? 'Break'
      : docState === 'break-paused'
        ? 'Break paused'
        : docState === 'break-over'
          ? 'Break over'
          : docState === 'overtime'
            ? 'Overtime'
            : docState === 'block-complete'
              ? 'Complete'
              : docState === 'paused'
                ? 'Paused'
                : docState === 'focusing'
                  ? 'Focusing'
                  : 'Ready';

  const subjectMeta = getSubjectMeta(snapshot.subject);
  const canSave = !snapshot.onBreak && snapshot.status !== 'idle' && displayMs >= 1000;

  let progressFraction = 0;
  let showProgressEdge = false;
  if (snapshot.onBreak) {
    showProgressEdge = true;
    progressFraction = isBreakOver ? 1 : 0.5;
  } else if (isPomodoro && (snapshot.targetMs || 0) > 0) {
    showProgressEdge = true;
    progressFraction = Math.min(1, Math.max(0, displayMs / (snapshot.targetMs || 1)));
  }

  const undoActive =
    Boolean(snapshot.undoHint) &&
    (snapshot.undoHint?.expiresAtMs ?? 0) > Date.now();

  const contextLabel = [
    snapshot.lectureName.trim() || 'Ready to focus',
    subjectMeta.code !== 'General' ? subjectMeta.label : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const isWideClock = clockParts.main.length > 5 || Boolean(clockParts.prefix);

  useEffect(() => {
    void window.electronAPI?.setMiniDockWideClock?.(isWideClock);
  }, [isWideClock]);

  const isCollapsedEdgeStrip =
    dockState.mode === 'docked' && !dockState.expanded && !hasPromptBanner;

  const handleRootMouseEnter = () => {
    hoveredRef.current = true;
    if (leaveRetractTimerRef.current !== null) {
      clearTimeout(leaveRetractTimerRef.current);
      leaveRetractTimerRef.current = null;
    }
    if (blurRetractTimerRef.current !== null) {
      clearTimeout(blurRetractTimerRef.current);
      blurRetractTimerRef.current = null;
    }
    if (dockModeRef.current === 'docked' && !dockExpandedRef.current) {
      if (hoverExpandTimerRef.current !== null) {
        clearTimeout(hoverExpandTimerRef.current);
      }
      hoverExpandTimerRef.current = setTimeout(() => {
        hoverExpandTimerRef.current = null;
        if (hoveredRef.current && dockModeRef.current === 'docked') {
          void window.electronAPI?.setMiniDockExpanded?.(true);
        }
      }, 100);
    }
  };

  const handleRootMouseLeave = () => {
    hoveredRef.current = false;
    if (hoverExpandTimerRef.current !== null) {
      clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
    if (!canAutoRetract()) return;
    if (leaveRetractTimerRef.current !== null) {
      clearTimeout(leaveRetractTimerRef.current);
    }
    leaveRetractTimerRef.current = setTimeout(() => {
      leaveRetractTimerRef.current = null;
      if (!hoveredRef.current && canAutoRetract()) {
        void window.electronAPI?.setMiniDockExpanded?.(false);
      }
    }, 1200);
  };

  const handleRootPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (
      e.target instanceof Element &&
      e.target.closest('button, input, form, a, select, textarea, .mini-no-drag')
    ) {
      return;
    }
    pointerCleanupRef.current?.();
    const api = window.electronAPI;
    if (!api) return;

    const startScreenX = e.screenX;
    const startScreenY = e.screenY;
    let startedDrag = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      if (pointerCleanupRef.current === cleanup) {
        pointerCleanupRef.current = null;
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.screenX - startScreenX, ev.screenY - startScreenY);
      if (!startedDrag && dist >= 5) {
        startedDrag = true;
        draggingRef.current = true;
        clearDockTimers();
        void api.startMiniDrag?.();
      }
      if (startedDrag) {
        api.moveMiniDrag?.();
      }
    };

    const finishPointer = (isCancel: boolean) => {
      cleanup();
      if (startedDrag) {
        draggingRef.current = false;
        void api.endMiniDrag?.();
        return;
      }
      if (!isCancel) {
        restoreMainWindowCleanly();
      }
    };

    const onPointerUp = () => finishPointer(false);
    const onPointerCancel = () => finishPointer(true);

    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  };

  return (
    <div
      className="mini-window-root"
      onMouseEnter={handleRootMouseEnter}
      onMouseLeave={handleRootMouseLeave}
      onPointerDown={handleRootPointerDown}
    >
      {isCollapsedEdgeStrip ? (
        <div
          className={`mini-edge-strip edge-${dockState.edge}`}
          role="button"
          tabIndex={0}
          title="Hover to expand controls · Click to open full window · Drag to move"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              restoreMainWindowCleanly();
            }
          }}
        >
          <span className="mini-edge-bar" aria-hidden="true" />
          <span className="mini-edge-dot" aria-hidden="true" />
          <span
            className={`mini-edge-clock num ${
              docState === 'ready'
                ? 'is-muted'
                : docState === 'overtime'
                  ? 'is-overtime'
                  : snapshot.onBreak
                    ? 'is-break'
                    : ''
            }`}
          >
            {clockParts.prefix}
            {clockParts.main}
            <span className="secs">{clockParts.secs}</span>
          </span>
          {isVoiceAwake && (
            <span
              className="mini-edge-awake-dot"
              title="Voice awake"
              aria-label="Voice awake"
            />
          )}
        </div>
      ) : (
        <div className={`mini-shell mode-${dockState.mode} edge-${dockState.edge}`}>
          {/* Top Optional Prompt Area (+88-112px above when active) */}
          {nudgeState?.active ? (
            <IdleNudgePrompt
              variant="mini"
          idleMinutes={nudgeState.idleMinutes}
          onStartStudy={() => {
            void window.electronAPI?.dismissIdleNudge?.('acknowledged');
            window.electronAPI?.sendStopwatchCommand('start');
          }}
          onDismiss={() => {
            void window.electronAPI?.dismissIdleNudge?.('acknowledged');
          }}
          onSnooze={(mins) => {
            setSnoozeOpen(false);
            void window.electronAPI?.setIdleNudgeInteracting?.(false);
            void window.electronAPI?.snoozeIdleNudge?.(mins);
          }}
          onSnoozeOpenChange={(open) => {
            setSnoozeOpen(open);
            void window.electronAPI?.setIdleNudgeInteracting?.(open);
          }}
        />
      ) : snapshot.microBreak ? (
        <div className="mini-prompt-banner mini-no-drag" role="status">
          <div className="mini-prompt-top">
            <span className="mini-prompt-heading">
              {snapshot.microBreak.phase === 'heads-up'
                ? 'Rest your eyes soon'
                : snapshot.microBreak.phase === 'resting'
                  ? `Rest your eyes · ${formatMmSs(snapshot.microBreak.remainingSeconds)}`
                  : 'Rest your eyes'}
            </span>
            <button
              type="button"
              className="mini-icon-btn"
              aria-label="Skip eye break"
              onClick={() => window.electronAPI?.sendStopwatchCommand('micro-skip')}
            >
              <IconX size={13} />
            </button>
          </div>
          <div className="mini-prompt-actions">
            {snapshot.microBreak.phase === 'resting' ? (
              <>
                <span className="mini-prompt-sub" style={{ flex: 1 }}>
                  {snapshot.microBreak.cue}
                </span>
                <button
                  type="button"
                  className="mini-btn-xs"
                  onClick={() => window.electronAPI?.sendStopwatchCommand('micro-skip')}
                >
                  Done
                </button>
              </>
            ) : (
              <>
                {snapshot.microBreak.phase === 'ready' && (
                  <button
                    type="button"
                    className="mini-btn-xs filled"
                    onClick={() =>
                      window.electronAPI?.sendStopwatchCommand('micro-start')
                    }
                  >
                    Start {snapshot.microBreak.durationSeconds}s
                  </button>
                )}
                <button
                  type="button"
                  className="mini-btn-xs"
                  onClick={() =>
                    window.electronAPI?.sendStopwatchCommand('micro-postpone')
                  }
                >
                  Postpone
                </button>
                <button
                  type="button"
                  className="mini-btn-xs"
                  onClick={() =>
                    window.electronAPI?.sendStopwatchCommand('micro-skip')
                  }
                >
                  Skip
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Row A: State dot + status/voice word + Eye | Expand + Minimise + Close */}
      <div className="mini-row-a">
        <div className="mini-row-a-left">
          <span className="mini-state-dot" aria-hidden="true" />
          {showVoiceDot && (
            <span
              className={`mini-voice-dot ${isVoiceAwake ? 'awake' : 'standby'}`}
              title={isVoiceAwake ? 'Voice awake' : 'Voice standby'}
            />
          )}
          <span className="mini-state-word">{statusWord}</span>
          {snapshot.presenceMonitoring && (
            <IconEye size={13} className="mini-cam-eye" />
          )}
        </div>

        <div className="mini-window-controls mini-no-drag">
          <button
            type="button"
            className={`mini-icon-btn ${dockState.mode === 'floating' ? 'is-pinned' : ''}`}
            title={
              dockState.mode === 'floating'
                ? 'Dock to screen edge'
                : 'Undock & resize floating mini window'
            }
            aria-label={
              dockState.mode === 'floating'
                ? 'Dock mini window to edge'
                : 'Pin as resizable floating window'
            }
            onClick={() => void window.electronAPI?.toggleMiniDockMode?.()}
          >
            <IconPushPin size={13} active={dockState.mode === 'floating'} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            title="Minimize to Taskbar"
            aria-label="Minimize to Taskbar"
            onClick={() => {
              clearDockTimers();
              void window.electronAPI?.minimizeMiniToTaskbar();
            }}
          >
            <IconMinus size={13} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            title="Expand to full window (F)"
            aria-label="Expand to full window"
            onClick={restoreMainWindowCleanly}
          >
            <IconMaximize size={13} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            title={
              snapshot.status === 'idle' && displayMs < 1000
                ? 'Quit Lapwork'
                : 'Restore & prompt before quit'
            }
            aria-label="Close mini timer"
            onClick={() => {
              clearDockTimers();
              if (snapshot.status === 'idle' && displayMs < 1000) {
                void window.electronAPI?.confirmQuit();
              } else {
                void window.electronAPI?.restoreMainWindowAndClose();
              }
            }}
          >
            <IconX size={13} />
          </button>
        </div>
      </div>

      {/* Row B: Serif 40px Clock | Primary Play/Pause + Save/Skip */}
      <div className="mini-row-b">
        <div
          className={`mini-clock num ${
            docState === 'ready'
              ? 'is-muted'
              : docState === 'overtime'
                ? 'is-overtime'
                : snapshot.onBreak
                  ? 'is-break'
                  : ''
          }`}
        >
          {clockParts.prefix}
          {clockParts.main}
          <span className="secs">{clockParts.secs}</span>
        </div>

        <div className="mini-controls mini-no-drag">
          <button
            type="button"
            className="mini-btn-primary"
            title={snapshot.status === 'running' ? 'Pause (Space)' : 'Start / Resume (Space)'}
            aria-label={snapshot.status === 'running' ? 'Pause' : 'Start or Resume'}
            onClick={() => window.electronAPI?.sendStopwatchCommand('toggle')}
          >
            {snapshot.status === 'running' ? (
              <IconPause size={16} />
            ) : (
              <IconPlay size={16} />
            )}
          </button>

          {snapshot.onBreak ? (
            <button
              type="button"
              className="mini-btn-save"
              onClick={() =>
                window.electronAPI?.sendStopwatchCommand('skip-break')
              }
            >
              Skip
            </button>
          ) : isBlockComplete ? (
            <button
              type="button"
              className="mini-btn-save"
              onClick={() =>
                window.electronAPI?.sendStopwatchCommand('take-break')
              }
            >
              Break
            </button>
          ) : (
            <button
              type="button"
              className="mini-btn-save"
              disabled={!canSave}
              title="Save session (Ctrl+S)"
              onClick={() => window.electronAPI?.sendStopwatchCommand('save')}
            >
              Save
            </button>
          )}
        </div>
      </div>

      {/* Row C: Context / Undo / Flow break */}
      <div className="mini-row-c">
        {undoActive ? (
          <div className="mini-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>
              {snapshot.undoHint?.kind === 'discard'
                ? 'Session discarded —'
                : 'Session saved —'}
            </span>
            <button
              type="button"
              className="mini-inline-link"
              onClick={() =>
                window.electronAPI?.sendStopwatchCommand('mini-undo')
              }
            >
              Undo
            </button>
          </div>
        ) : snapshot.flowOfferMinutes && !snapshot.onBreak && snapshot.status === 'idle' ? (
          <div className="mini-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
            <button
              type="button"
              className="mini-inline-link num"
              onClick={() =>
                window.electronAPI?.sendStopwatchCommand('flow-break')
              }
            >
              Take {snapshot.flowOfferMinutes}m break
            </button>
            <button
              type="button"
              className="mini-inline-muted"
              aria-label="Dismiss break offer"
              onClick={() =>
                window.electronAPI?.sendStopwatchCommand('flow-dismiss')
              }
            >
              Dismiss
            </button>
          </div>
        ) : snapshot.onBreak ? (
          <span className="mini-context-text num">
            {isBreakOver
              ? 'Break finished'
              : `Break · Round ${snapshot.round || 1} of ${snapshot.roundsBeforeLong || 4}`}
          </span>
        ) : (
          <span className="mini-context-text" title={contextLabel}>
            {contextLabel}
          </span>
        )}
      </div>

      {/* Bottom 2px progress edge */}
      {showProgressEdge && (
        <div className="mini-progress-edge" aria-hidden="true">
          <div
            className="mini-progress-edge-fill"
            style={{ width: `${Math.round(progressFraction * 100)}%` }}
          />
        </div>
      )}
        </div>
      )}
    </div>
  );
}

export default MiniStopwatch;
