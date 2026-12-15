import React, { useEffect, useRef, useState } from 'react';
import type { MiniNudgeStatePayload } from '../types/global';
import { IconX } from './icons';

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, input, form, a, select, textarea, [data-no-body-dismiss]'),
  );
}

function resolveTheme(): 'dark' | 'light' {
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

const StandaloneIdleNudge: React.FC = () => {
  const [nudge, setNudge] = useState<MiniNudgeStatePayload>({
    active: true,
    durationMs: 0,
    idleMinutes: 5,
  });
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customMins, setCustomMins] = useState('45');
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const parsed = Number(customMins);
  const isCustomValid = Number.isFinite(parsed) && parsed >= 1 && parsed <= 120;

  const setSnoozeState = (nextOpen: boolean) => {
    setSnoozeOpen(nextOpen);
    if (!nextOpen) {
      setCustomOpen(false);
    }
    void window.electronAPI?.setNudgeSnoozeOpen?.(nextOpen);
  };

  useEffect(() => {
    const syncTheme = (explicit?: 'light' | 'dark') => {
      document.documentElement.dataset.theme = explicit || resolveTheme();
    };
    syncTheme();

    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    const onStorage = () => syncTheme();
    window.addEventListener('storage', onStorage);

    if (!api) {
      return () => {
        window.removeEventListener('storage', onStorage);
      };
    }

    const applyPayload = (payload: MiniNudgeStatePayload | null | undefined) => {
      if (!payload) return;
      if (payload.theme === 'light' || payload.theme === 'dark') {
        syncTheme(payload.theme);
      } else {
        syncTheme();
      }
      setNudge(payload);
      if (!payload.active) {
        setSnoozeOpen(false);
        setCustomOpen(false);
      }
    };

    const unsub = api.onNudgeState?.(applyPayload);
    void api.getNudgeState?.().then(applyPayload);

    return () => {
      window.removeEventListener('storage', onStorage);
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (!snoozeOpen || !customOpen) return;
    void window.electronAPI?.focusNudgeWindow?.();
    const id = window.setTimeout(() => {
      customInputRef.current?.focus();
      customInputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(id);
  }, [snoozeOpen, customOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (snoozeOpen) {
          setSnoozeState(false);
        } else {
          void window.electronAPI?.dismissIdleNudge?.('acknowledged');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snoozeOpen]);

  const handleStart = () => {
    setSnoozeState(false);
    void window.electronAPI?.dismissIdleNudge?.('acknowledged');
    window.electronAPI?.sendStopwatchCommand('start');
  };

  const handleDismiss = () => {
    setSnoozeState(false);
    void window.electronAPI?.dismissIdleNudge?.('acknowledged');
  };

  const handleSnooze = (minutes: number) => {
    setSnoozeState(false);
    void window.electronAPI?.snoozeIdleNudge?.(minutes);
  };

  const idleMins = Math.max(1, Math.round(nudge.idleMinutes || 5));

  return (
    <div
      className={
        snoozeOpen
          ? 'nudge-card nudge-snooze-paused'
          : 'nudge-card nudge-blink'
      }
      role="alertdialog"
      aria-label="Idle blink nudge"
      data-idle-nudge-card="true"
      onClick={(e) => {
        if (snoozeOpen) return;
        if (isInteractiveControl(e.target)) return;
        handleDismiss();
      }}
    >
      <div className="nudge-row-top">
        <div className="nudge-title-wrap">
          <span className="nudge-dot" aria-hidden="true" />
          <span className="nudge-label num">
            {snoozeOpen ? 'Snooze nudge' : `Timer idle · ${idleMins}m`}
          </span>
        </div>
        <button
          type="button"
          className="nudge-icon-btn"
          onClick={() => (snoozeOpen ? setSnoozeState(false) : handleDismiss())}
          aria-label={snoozeOpen ? 'Cancel snooze' : 'Dismiss nudge'}
          title={snoozeOpen ? 'Back' : 'Dismiss'}
        >
          <IconX size={13} />
        </button>
      </div>

      {snoozeOpen ? (
        <div className="nudge-snooze-panel" data-no-body-dismiss="true">
          <div className="nudge-snooze-chips">
            {[15, 30, 60].map((m) => (
              <button
                key={m}
                type="button"
                className="nudge-btn num"
                onClick={() => handleSnooze(m)}
              >
                {m >= 60 ? `${m / 60}h` : `${m}m`}
              </button>
            ))}
            <button
              type="button"
              className={`nudge-btn ${customOpen ? 'primary' : ''}`}
              onClick={() => {
                setCustomOpen(true);
                void window.electronAPI?.focusNudgeWindow?.();
              }}
            >
              Custom
            </button>
          </div>
          <form
            className="nudge-custom-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isCustomValid) return;
              handleSnooze(Math.round(parsed));
            }}
          >
            <input
              ref={customInputRef}
              type="number"
              min={1}
              max={120}
              className="nudge-custom-input num"
              value={customMins}
              onFocus={() => {
                setCustomOpen(true);
                void window.electronAPI?.focusNudgeWindow?.();
              }}
              onChange={(e) => setCustomMins(e.target.value)}
              aria-label="Custom snooze minutes up to 120"
            />
            <span className="nudge-custom-hint">min (max 120)</span>
            <button
              type="submit"
              className="nudge-btn primary"
              disabled={!isCustomValid}
            >
              Set
            </button>
          </form>
        </div>
      ) : (
        <div className="nudge-row-actions">
          <button
            type="button"
            className="nudge-btn primary"
            style={{ flex: 1 }}
            onClick={handleStart}
          >
            Start
          </button>
          <button
            type="button"
            className="nudge-btn quiet"
            onClick={handleDismiss}
          >
            Dismiss
          </button>
          <button
            type="button"
            className="nudge-btn"
            onClick={() => setSnoozeState(true)}
            aria-expanded={snoozeOpen}
          >
            Snooze ▾
          </button>
        </div>
      )}
    </div>
  );
};

export default StandaloneIdleNudge;
