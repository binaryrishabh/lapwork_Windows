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
  const [expandedFromPill, setExpandedFromPill] = useState(false);

  const phase = microBreakRuntime.promptPhase;

  useEffect(() => {
    setExpandedFromPill(false);
  }, [phase, microBreakRuntime.promptOpenedAtEpochMs]);

  useEffect(() => {
    if (!microBreakConfig.enabled || phase === 'none') return;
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
      <div className="floating-prompt-card" role="status" aria-live="polite">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 className="floating-prompt-title">Rest your eyes soon</h3>
          <button
            type="button"
            className="btn-quiet btn-quiet-sm"
            onClick={() => skipMicroBreak()}
            aria-label="Skip eye break"
          >
            <IconX size={14} />
          </button>
        </div>
        <p className="floating-prompt-copy">Micro-break in about 15 seconds.</p>
        <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
          <button
            type="button"
            className="btn-outline-sm"
            onClick={() => postponeMicroBreak(5)}
          >
            Postpone 5 min
          </button>
          <button
            type="button"
            className="btn-quiet btn-quiet-sm"
            onClick={() => skipMicroBreak()}
          >
            Skip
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
      <div className="floating-prompt-card" role="status" aria-live="polite">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 className="floating-prompt-title">Rest your eyes</h3>
          <button
            type="button"
            className="btn-outline-sm"
            onClick={() => skipMicroBreak()}
          >
            Done
          </button>
        </div>

        <div className="floating-prompt-timer num">
          {formatMmSs(remainingSec)}
        </div>

        <ul className="floating-prompt-cues">
          <li>Look far</li>
          <li>Blink slowly</li>
          <li>Sit back</li>
        </ul>
      </div>
    );
  }

  const openedAt = microBreakRuntime.promptOpenedAtEpochMs ?? nowMs;
  const isCollapsed = !expandedFromPill && nowMs - openedAt >= 60_000;

  if (isCollapsed) {
    return (
      <button
        type="button"
        className="floating-prompt-pill"
        onClick={() => setExpandedFromPill(true)}
      >
        Eye break waiting
      </button>
    );
  }

  return (
    <div className="floating-prompt-card" role="status" aria-live="polite">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 className="floating-prompt-title">Rest your eyes</h3>
        <button
          type="button"
          className="btn-quiet btn-quiet-sm"
          onClick={() => skipMicroBreak()}
          aria-label="Dismiss eye break"
        >
          <IconX size={14} />
        </button>
      </div>

      <p className="floating-prompt-copy">{cue}</p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn-primary-sm"
          onClick={() => startMicroBreakNow()}
        >
          Start {microBreakConfig.durationSeconds}s
        </button>
        <button
          type="button"
          className="btn-outline-sm"
          onClick={() => postponeMicroBreak(5)}
        >
          Postpone 5 min
        </button>
        <button
          type="button"
          className="btn-quiet btn-quiet-sm"
          onClick={() => skipMicroBreak()}
        >
          Skip
        </button>
      </div>
    </div>
  );
}

export default MicroBreakPrompt;
