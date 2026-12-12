import React, { useEffect, useRef, useState } from 'react';
import { formatClock, formatMinutesRounded } from '../utils/formatTime';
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
    receivedAt: Date.now(),
  });
  const [displayMs, setDisplayMs] = useState(0);
  const [isFocused, setIsFocused] = useState(true);
  const [voiceListening, setVoiceListening] = useState(false);
  const [nudgeState, setNudgeState] = useState<MiniNudgeStatePayload | null>(
    null,
  );

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const nudgeActiveRef = useRef(false);
  nudgeActiveRef.current = Boolean(nudgeState?.active);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return;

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
        receivedAt: data?.receivedAt || Date.now(),
      };
      setSnapshot(next);
      setDisplayMs(next.elapsedMs);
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
        setNudgeState(payload?.active ? payload : null);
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
      api.removeWindowBlurListener();
      api.removeWindowFocusListener();
      api.removeStopwatchStateListener();
      api.removeVoiceEventListener?.();
      unsubNudge?.();
    };
  }, []);

  // Smooth rAF interpolation between 250ms main-window snapshots
  useEffect(() => {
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
  }, [snapshot.status, snapshot.elapsedMs, snapshot.receivedAt]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && nudgeActiveRef.current) {
        e.preventDefault();
        void window.electronAPI?.dismissIdleNudge?.();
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
    snapshot.status !== 'idle' && displayMs >= 1000;
  const isVoiceAwake = snapshot.voiceWakeStage === 'awake';
  const showVoiceDot =
    !isVoiceAwake &&
    (voiceListening || snapshot.voiceWakeStage === 'standby');
  const isNudgeActive = Boolean(nudgeState?.active);

  if (isNudgeActive && nudgeState) {
    return (
      <div
        className="mini-pill nudge-active"
        role="alertdialog"
        aria-label="Timer idle nudge"
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) {
            void window.electronAPI?.dismissIdleNudge?.();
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
            onClick={() => void window.electronAPI?.dismissIdleNudge?.()}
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
              title="Snooze idle nudges for 1 hour"
              onClick={() => void window.electronAPI?.snoozeIdleNudge?.(60)}
            >
              Snooze 1h
            </button>
            <button
              type="button"
              className="mini-action-btn nudge-start"
              title="Start focus timer now"
              onClick={() => {
                window.electronAPI?.sendStopwatchCommand('start');
                void window.electronAPI?.dismissIdleNudge?.();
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

  return (
    <div
      className={`mini-pill state-${snapshot.status} ${
        isFocused ? 'focused' : 'unfocused'
      }${isVoiceAwake ? ' voice-awake' : ''}`}
      onMouseDown={() => window.electronAPI?.focusMiniWindow()}
    >
      {/* Top Draggable Context Strip */}
      <div className="mini-top-row">
        <div className="mini-context">
          <span
            className="mini-subject-pill subject-pill"
            data-subject={subjectMeta.colorToken}
          >
            <span className="subject-dot" />
            {subjectMeta.code}
          </span>
          <span
            className="mini-lecture-title"
            title={snapshot.lectureName || 'Ready to focus'}
          >
            {snapshot.lectureName || 'Ready to focus'}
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
            <IconMinus size={12} />
          </button>
          <button
            type="button"
            className="mini-win-btn"
            title="Expand to main window (F)"
            onClick={() => void window.electronAPI?.restoreMainWindow()}
          >
            <IconMaximize size={12} />
          </button>
          <button
            type="button"
            className="mini-win-btn danger"
            title={
              snapshot.status === 'idle' && displayMs < 1000
                ? 'Quit lapwork'
                : 'Restore & prompt before quit'
            }
            onClick={() => {
              if (snapshot.status === 'idle' && displayMs < 1000) {
                void window.electronAPI?.confirmQuit();
              } else {
                void window.electronAPI?.restoreMainWindowAndClose();
              }
            }}
          >
            <IconX size={12} />
          </button>
        </div>
      </div>

      {/* Bottom Clock & Controls */}
      <div className="mini-bottom-row">
        <div className="mini-clock-group">
          <span className={`mini-status-dot state-${snapshot.status}`} />
          {showVoiceDot && (
            <span
              className="mini-voice-dot"
              title="Voice standby active"
              aria-label="Voice standby"
            />
          )}
          <span className="mini-clock mono">{formatClock(displayMs)}</span>
          {isVoiceAwake && (
            <span className="mini-awake-pill" title="Awake — speak command">
              Listening...
            </span>
          )}
          {snapshot.subtractedMs !== 0 && (
            <span
              className={`mini-adj-tag mono${snapshot.subtractedMs < 0 ? ' added' : ''}`}
            >
              {snapshot.subtractedMs > 0
                ? `−${formatMinutesRounded(snapshot.subtractedMs)}`
                : `+${formatMinutesRounded(Math.abs(snapshot.subtractedMs))}`}
            </span>
          )}
        </div>

        <div className="mini-controls">
          <button
            type="button"
            className={`mini-action-btn primary state-${snapshot.status}`}
            title={snapshot.status === 'running' ? 'Pause (Space)' : 'Start / Resume (Space)'}
            onClick={() => window.electronAPI?.sendStopwatchCommand('toggle')}
          >
            {snapshot.status === 'running' ? (
              <IconPause size={13} />
            ) : (
              <IconPlay size={13} />
            )}
          </button>

          <button
            type="button"
            className="mini-action-btn mono"
            title="Subtract 15 minutes"
            disabled={!canActOnElapsed}
            onClick={() =>
              window.electronAPI?.sendStopwatchCommand('subtract-15')
            }
          >
            −15m
          </button>

          <button
            type="button"
            className="mini-action-btn save"
            title="Save & Reset (Ctrl+S)"
            disabled={!canActOnElapsed}
            onClick={() => window.electronAPI?.sendStopwatchCommand('save')}
          >
            <IconSave size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default MiniStopwatch;
