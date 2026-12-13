import React, { useEffect, useRef, useState } from 'react';
import { formatClock } from '../utils/formatTime';
import { formatMmSs } from '../utils/pomodoro';
import { getSubjectMeta } from '../utils/subjects';
import type {
  MiniNudgeStatePayload,
  TimerSnapshotPayload,
} from '../types/global';
import {
  IconMaximize,
  IconMinus,
  IconPause,
  IconPlay,
  IconSave,
  IconX,
} from './icons';

function MiniStopwatch() {
  const [snapshot, setSnapshot] = useState<TimerSnapshotPayload>({
    status: 'idle',
    elapsedMs: 0,
    lectureName: '',
    subject: 'General',
    subtractedMs: 0,
    voiceWakeStage: 'off',
    voiceStatus: 'off',
    voiceFeedback: null,
    receivedAt: Date.now(),
  });
  const [displayMs, setDisplayMs] = useState(0);
  const [isFocused, setIsFocused] = useState(true);
  const [voiceListening, setVoiceListening] = useState(false);
  const [nudgeState, setNudgeState] = useState<MiniNudgeStatePayload | null>(
    null,
  );
  const [snoozePickerOpen, setSnoozePickerOpen] = useState(false);
  const [customSnoozeMins, setCustomSnoozeMins] = useState('45');

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const nudgeActiveRef = useRef(false);
  nudgeActiveRef.current = Boolean(nudgeState?.active);
  const snoozeOpenRef = useRef(false);
  snoozeOpenRef.current = snoozePickerOpen;

  useEffect(() => {
    const syncTheme = () => {
      try {
        const stored = localStorage.getItem('lapwork-theme');
        if (stored === 'light' || stored === 'dark') {
          document.documentElement.setAttribute('data-theme', stored);
        }
      } catch {
        // ignore
      }
    };
    window.addEventListener('storage', syncTheme);
    window.addEventListener('focus', syncTheme);

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) {
      return () => {
        window.removeEventListener('storage', syncTheme);
        window.removeEventListener('focus', syncTheme);
      };
    }

    api.onWindowBlur(() => setIsFocused(false));
    api.onWindowFocus(() => setIsFocused(true));
    api.onStopwatchStateUpdate((data) => {
      const next: TimerSnapshotPayload = {
        status: data?.status || 'idle',
        elapsedMs: Number.isFinite(data?.elapsedMs) ? data.elapsedMs : 0,
        lectureName: data?.lectureName || '',
        subject: data?.subject || 'General',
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
        mode: data?.mode === 'pomodoro' ? 'pomodoro' : 'stopwatch',
        phase:
          data?.phase === 'pomodoro' ||
          data?.phase === 'overtime' ||
          data?.phase === 'break'
            ? data.phase
            : 'stopwatch',
        targetMs: Number.isFinite(data?.targetMs) ? data.targetMs : 0,
        round: Number.isFinite(data?.round) ? data.round : 0,
        roundsBeforeLong: Number.isFinite(data?.roundsBeforeLong)
          ? data.roundsBeforeLong
          : 0,
        breakRemainingSec: Number.isFinite(data?.breakRemainingSec)
          ? data.breakRemainingSec
          : 0,
        onBreak: Boolean(data?.onBreak),
        receivedAt: data?.receivedAt || Date.now(),
      };
      setSnapshot(next);
      setDisplayMs(
        next.onBreak
          ? Math.max(0, (next.breakRemainingSec || 0) * 1000)
          : next.elapsedMs,
      );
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

    let unsubNudge: (() => void) | undefined;
    if (api.onMiniNudgeState) {
      unsubNudge = api.onMiniNudgeState((payload) => {
        const active = Boolean(payload?.active);
        setNudgeState(active ? payload : null);
        if (!active) {
          setSnoozePickerOpen(false);
          void api.resizeMiniForSnooze?.(false);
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

    return () => {
      window.removeEventListener('storage', syncTheme);
      window.removeEventListener('focus', syncTheme);
      api.removeWindowBlurListener();
      api.removeWindowFocusListener();
      api.removeStopwatchStateListener();
      api.removeVoiceEventListener?.();
      unsubNudge?.();
    };
  }, []);

  // Smooth rAF interpolation between 250ms main-window snapshots
  useEffect(() => {
    if (snapshot.onBreak) {
      const baseMs = Math.max(0, (snapshot.breakRemainingSec || 0) * 1000);
      if (snapshot.status !== 'running') {
        setDisplayMs(baseMs);
        return;
      }
      let rafId = 0;
      const tick = () => {
        const snap = snapshotRef.current;
        const delta = Math.max(0, Date.now() - (snap.receivedAt || Date.now()));
        setDisplayMs(
          Math.max(0, (snap.breakRemainingSec || 0) * 1000 - delta),
        );
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(rafId);
    }

    if (snapshot.status !== 'running') {
      setDisplayMs(snapshot.elapsedMs);
      return;
    }

    let rafId = 0;
    const tick = () => {
      const snap = snapshotRef.current;
      const delta = Math.max(0, Date.now() - (snap.receivedAt || Date.now()));
      setDisplayMs(snap.elapsedMs + delta);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    snapshot.status,
    snapshot.elapsedMs,
    snapshot.receivedAt,
    snapshot.onBreak,
    snapshot.breakRemainingSec,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && nudgeActiveRef.current) {
        e.preventDefault();
        if (snoozeOpenRef.current) {
          setSnoozePickerOpen(false);
          void window.electronAPI?.resizeMiniForSnooze?.(false);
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
        void window.electronAPI?.restoreMainWindow();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const subjectMeta = getSubjectMeta(snapshot.subject);
  const canActOnElapsed =
    !snapshot.onBreak && snapshot.status !== 'idle' && displayMs >= 1000;
  const isVoiceAwake = snapshot.voiceWakeStage === 'awake';
  const isVoiceProcessing =
    snapshot.voiceFeedback === 'Understanding...' ||
    snapshot.voiceFeedback === 'Transcribing offline...';
  const showVoiceDot =
    !isVoiceAwake &&
    (snapshot.voiceStatus === 'listening' ||
      voiceListening ||
      snapshot.voiceWakeStage === 'standby');
  const isNudgeActive = Boolean(nudgeState?.active);

  const parsedCustomSnooze = Number(customSnoozeMins);
  const isCustomSnoozeValid =
    Number.isFinite(parsedCustomSnooze) &&
    parsedCustomSnooze >= 1 &&
    parsedCustomSnooze <= 120;
  const isOverMaxSnooze =
    Number.isFinite(parsedCustomSnooze) && parsedCustomSnooze > 120;

  const openSnoozePicker = () => {
    setSnoozePickerOpen(true);
    void window.electronAPI?.setIdleNudgeInteracting?.(true);
    void window.electronAPI?.resizeMiniForSnooze?.(true);
  };

  const cancelSnoozePicker = () => {
    setSnoozePickerOpen(false);
    void window.electronAPI?.resizeMiniForSnooze?.(false);
    void window.electronAPI?.setIdleNudgeInteracting?.(false);
  };

  const applySnoozeMinutes = (mins: number) => {
    const safeMins = Math.min(120, Math.max(1, Math.round(mins)));
    setSnoozePickerOpen(false);
    void window.electronAPI?.resizeMiniForSnooze?.(false);
    void window.electronAPI?.snoozeIdleNudge?.(safeMins);
  };

  if (isNudgeActive && nudgeState) {
    if (snoozePickerOpen) {
      return (
        <div
          className="mini-pill nudge-active snooze-open"
          role="dialog"
          aria-label="Snooze idle nudge"
        >
          <div className="mini-nudge-top">
            <div className="mini-nudge-title-group">
              <span className="mini-nudge-dot" />
              <span className="mini-nudge-title">Snooze idle reminder</span>
            </div>
            <button
              type="button"
              className="mini-win-btn"
              title="Cancel snooze"
              aria-label="Cancel snooze"
              onClick={cancelSnoozePicker}
            >
              <IconX size={12} />
            </button>
          </div>

          <div className="mini-snooze-presets">
            {[
              [15, '15m'],
              [30, '30m'],
              [60, '1h'],
              [120, '2h'],
            ].map(([mins, label]) => (
              <button
                key={mins}
                type="button"
                className="mini-action-btn nudge-snooze"
                onClick={() => applySnoozeMinutes(Number(mins))}
              >
                {label}
              </button>
            ))}
          </div>

          <form
            className="mini-snooze-custom-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isCustomSnoozeValid) return;
              applySnoozeMinutes(parsedCustomSnooze);
            }}
          >
            <input
              type="number"
              min={1}
              max={120}
              step={1}
              className="mini-snooze-input mono"
              value={customSnoozeMins}
              onChange={(e) => setCustomSnoozeMins(e.target.value)}
              placeholder="min"
              aria-label="Custom snooze minutes (1 to 120)"
            />
            <span className={`mini-snooze-hint ${isOverMaxSnooze ? 'warn' : ''}`}>
              {isOverMaxSnooze ? 'Max 2 hours (120 min)' : 'min (max 120)'}
            </span>
            <div className="mini-nudge-actions">
              <button
                type="button"
                className="mini-action-btn"
                onClick={cancelSnoozePicker}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="mini-action-btn nudge-start"
                disabled={!isCustomSnoozeValid}
              >
                Set
              </button>
            </div>
          </form>
        </div>
      );
    }

    return (
      <div
        className="mini-pill nudge-active"
        role="alertdialog"
        aria-label="Timer idle nudge"
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) {
            void window.electronAPI?.dismissIdleNudge?.('acknowledged');
          }
        }}
      >
        <div className="mini-nudge-top">
          <div className="mini-nudge-title-group">
            <span className="mini-nudge-dot" />
            <span className="mini-nudge-title">
              Timer idle · Ready to focus?
            </span>
          </div>
          <button
            type="button"
            className="mini-win-btn"
            title="Dismiss nudge"
            aria-label="Dismiss"
            onClick={() =>
              void window.electronAPI?.dismissIdleNudge?.('acknowledged')
            }
          >
            <IconX size={12} />
          </button>
        </div>

        <div className="mini-nudge-bottom">
          <span className="mini-nudge-sub mono">
            Active {nudgeState.idleMinutes}m untracked
          </span>
          <div className="mini-nudge-actions">
            <button
              type="button"
              className="mini-action-btn nudge-snooze"
              title="Choose snooze duration (up to 2 hours)"
              onClick={openSnoozePicker}
            >
              Snooze
            </button>
            <button
              type="button"
              className="mini-action-btn nudge-start"
              title="Start focus timer now"
              onClick={() => {
                window.electronAPI?.sendStopwatchCommand('start');
                void window.electronAPI?.dismissIdleNudge?.('acknowledged');
              }}
            >
              <IconPlay size={12} />
              <span>Start</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isPomodoroOvertime =
    !snapshot.onBreak &&
    snapshot.phase === 'overtime' &&
    (snapshot.targetMs || 0) > 0 &&
    displayMs >= (snapshot.targetMs || 0);
  const isPomodoroCountdown =
    !snapshot.onBreak &&
    snapshot.mode === 'pomodoro' &&
    (snapshot.targetMs || 0) > 0 &&
    !isPomodoroOvertime;
  const formattedMiniClock = snapshot.onBreak
    ? formatMmSs(Math.ceil(displayMs / 1000))
    : isPomodoroOvertime
      ? `+${formatClock(Math.max(0, displayMs - (snapshot.targetMs || 0)))}`
      : isPomodoroCountdown
        ? formatMmSs(Math.ceil(Math.max(0, (snapshot.targetMs || 0) - displayMs) / 1000))
        : formatClock(displayMs);

  const pillPhaseClass = snapshot.onBreak
    ? 'state-break'
    : isPomodoroOvertime
      ? 'state-overtime'
      : `state-${snapshot.status}`;
  const dotPhaseClass = snapshot.onBreak
    ? snapshot.status === 'paused'
      ? 'state-paused'
      : 'state-break'
    : isPomodoroOvertime
      ? 'state-overtime'
      : `state-${snapshot.status}`;

  return (
    <div
      className={`mini-pill ${pillPhaseClass} ${
        isFocused ? 'focused' : 'unfocused'
      }${isVoiceAwake ? ' voice-awake' : ''}`}
      onMouseDown={() => window.electronAPI?.focusMiniWindow()}
    >
      {/* Top Draggable Context Strip */}
      <div className="mini-top-row">
        <div className="mini-context">
          <span
            className="mini-subject-pill subject-pill"
            data-subject={snapshot.onBreak ? 'subject-general' : subjectMeta.colorToken}
          >
            <span className="subject-dot" />
            {snapshot.onBreak ? 'Break' : subjectMeta.code}
          </span>
          <span
            className="mini-lecture-title"
            title={
              snapshot.onBreak
                ? 'Break in progress'
                : snapshot.lectureName || 'Ready to focus'
            }
          >
            {snapshot.onBreak
              ? 'Rest & Recharge'
              : snapshot.lectureName || 'Ready to focus'}
          </span>
        </div>

        <div className="mini-window-btns">
          <button
            type="button"
            className="mini-win-btn"
            title="Minimize to Taskbar"
            aria-label="Minimize to Taskbar"
            onClick={() => void window.electronAPI?.minimizeMiniToTaskbar()}
          >
            <IconMinus size={13} />
          </button>
          <button
            type="button"
            className="mini-win-btn"
            title="Expand to main window (F)"
            aria-label="Expand to full window"
            onClick={() => void window.electronAPI?.restoreMainWindow()}
          >
            <IconMaximize size={13} />
          </button>
          <button
            type="button"
            className="mini-win-btn danger"
            title={
              snapshot.status === 'idle' && displayMs < 1000
                ? 'Quit lapwork'
                : 'Restore & prompt before quit'
            }
            aria-label="Close mini timer"
            onClick={() => {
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

      {/* Bottom Clock & Clean Action Row */}
      <div className="mini-bottom-row">
        <div className="mini-clock-group">
          <span className={`mini-status-dot ${dotPhaseClass}`} />
          {showVoiceDot && (
            <span
              className="mini-voice-dot"
              title="Voice standby active"
              aria-label="Voice standby"
            />
          )}
          <span className="mini-clock mono">{formattedMiniClock}</span>
          {!snapshot.onBreak && isPomodoroOvertime && (
            <span className="mini-adj-tag overtime mono" title="Flow-State Overtime">
              OT
            </span>
          )}
          {isVoiceAwake && (
            <span
              className="mini-awake-pill"
              title={
                snapshot.voiceFeedback || 'Awake — speak command'
              }
            >
              {isVoiceProcessing ? 'Thinking…' : 'Awake'}
            </span>
          )}
        </div>

        <div className="mini-controls">
          <button
            type="button"
            className={`mini-action-btn primary state-${snapshot.status}`}
            title={snapshot.status === 'running' ? 'Pause (Space)' : 'Start / Resume (Space)'}
            aria-label={snapshot.status === 'running' ? 'Pause' : 'Start or Resume'}
            onClick={() => window.electronAPI?.sendStopwatchCommand('toggle')}
          >
            {snapshot.status === 'running' ? (
              <IconPause size={14} />
            ) : (
              <IconPlay size={14} />
            )}
          </button>

          <button
            type="button"
            className="mini-action-btn save"
            title="Save & Reset (Ctrl+S)"
            aria-label="Save session"
            disabled={!canActOnElapsed}
            onClick={() => window.electronAPI?.sendStopwatchCommand('save')}
          >
            <IconSave size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default MiniStopwatch;
