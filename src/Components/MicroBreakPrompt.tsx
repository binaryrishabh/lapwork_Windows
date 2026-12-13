import React, { useEffect, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import { MICRO_BREAK_CUES } from '../utils/microBreaks';
import { formatMmSs } from '../utils/pomodoro';
import { IconX } from './icons';

function MicroBreakPrompt() {
  const microBreakConfig = useStudyStore((s) => s.microBreakConfig);
  const microBreakRuntime = useStudyStore((s) => s.microBreakRuntime);
  const startMicroBreakNow = useStudyStore((s) => s.startMicroBreakNow);
  const postponeMicroBreak = useStudyStore((s) => s.postponeMicroBreak);
  const skipMicroBreak = useStudyStore((s) => s.skipMicroBreak);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const phase = microBreakRuntime.promptPhase;

  useEffect(() => {
    if (!microBreakConfig.enabled || phase !== 'resting') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [microBreakConfig.enabled, phase]);

  if (!microBreakConfig.enabled || phase === 'none') {
    return null;
  }

  const cue =
    MICRO_BREAK_CUES[
      Math.abs(microBreakRuntime.cueIndex) % MICRO_BREAK_CUES.length
    ];

  if (phase === 'heads-up') {
    return (
      <div
        className="micro-break-card heads-up"
        role="status"
        aria-live="polite"
      >
        <div className="micro-break-row">
          <span className="micro-break-dot" />
          <span className="micro-break-head">Micro-break in ~15s</span>
          <button
            type="button"
            className="btn btn-xs btn-surface"
            onClick={() => postponeMicroBreak(5)}
          >
            +5m
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-xs"
            onClick={() => skipMicroBreak()}
            aria-label="Dismiss micro-break"
            title="Skip"
          >
            <IconX size={12} />
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'resting') {
    const started = microBreakRuntime.restStartedAtEpochMs ?? nowMs;
    const remainingSec = Math.max(
      0,
      Math.ceil(
        (microBreakConfig.durationSeconds * 1000 - (nowMs - started)) / 1000,
      ),
    );
    return (
      <div
        className="micro-break-card resting"
        role="status"
        aria-live="polite"
      >
        <div className="micro-break-row">
          <span className="micro-break-title">Micro-Break</span>
          <span className="micro-break-timer mono">
            {formatMmSs(remainingSec)}
          </span>
          <button
            type="button"
            className="btn btn-xs btn-surface"
            onClick={() => skipMicroBreak()}
          >
            Done
          </button>
        </div>
        <p className="micro-break-cue">{cue}</p>
      </div>
    );
  }

  return (
    <div className="micro-break-card ready" role="status" aria-live="polite">
      <div className="micro-break-row">
        <span className="micro-break-title">
          Micro-Break · {microBreakConfig.durationSeconds}s
        </span>
        <button
          type="button"
          className="icon-btn icon-btn-xs"
          onClick={() => skipMicroBreak()}
          aria-label="Skip micro-break"
          title="Skip"
        >
          <IconX size={12} />
        </button>
      </div>
      <p className="micro-break-cue">{cue}</p>
      <div className="micro-break-actions">
        <button
          type="button"
          className="btn btn-xs btn-running"
          onClick={() => startMicroBreakNow()}
        >
          Start {microBreakConfig.durationSeconds}s
        </button>
        <button
          type="button"
          className="btn btn-xs btn-surface"
          onClick={() => postponeMicroBreak(5)}
        >
          +5m
        </button>
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => skipMicroBreak()}
        >
          Skip
        </button>
      </div>
    </div>
  );
}

export default MicroBreakPrompt;
