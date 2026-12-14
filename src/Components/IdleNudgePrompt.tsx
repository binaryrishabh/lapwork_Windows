import React, { useState } from 'react';
import { IconX } from './icons';

interface IdleNudgePromptProps {
  idleMinutes: number;
  variant?: 'mini' | 'floating';
  onStartStudy: () => void;
  onDismiss: () => void;
  onSnooze: (minutes: number) => void;
  onSnoozeOpenChange?: (open: boolean) => void;
  onHoverChange?: (hovering: boolean) => void;
}

function isInteractiveNudgeControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, input, form, a, select, textarea, [data-no-body-dismiss]'),
  );
}

const IdleNudgePrompt: React.FC<IdleNudgePromptProps> = ({
  idleMinutes,
  variant = 'floating',
  onStartStudy,
  onDismiss,
  onSnooze,
  onSnoozeOpenChange,
  onHoverChange,
}) => {
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [customMins, setCustomMins] = useState('45');

  const parsed = Number(customMins);
  const isValid = Number.isFinite(parsed) && parsed >= 1 && parsed <= 120;

  const setOpen = (next: boolean) => {
    setSnoozeOpen(next);
    onSnoozeOpenChange?.(next);
  };

  if (variant === 'mini') {
    if (snoozeOpen) {
      return (
        <div
          className="mini-prompt-banner mini-no-drag nudge-snooze-paused"
          role="dialog"
          aria-label="Snooze idle nudge"
          data-idle-nudge-card="true"
          onMouseEnter={() => onHoverChange?.(true)}
          onMouseLeave={() => onHoverChange?.(false)}
        >
          <div className="mini-prompt-top">
            <span className="mini-prompt-heading">Snooze nudge</span>
            <button
              type="button"
              className="mini-icon-btn"
              onClick={() => setOpen(false)}
              aria-label="Cancel snooze"
            >
              <IconX size={13} />
            </button>
          </div>
          <div className="mini-prompt-actions">
            {[15, 30, 60, 120].map((m) => (
              <button
                key={m}
                type="button"
                className="mini-btn-xs num"
                onClick={() => {
                  setOpen(false);
                  onSnooze(m);
                }}
              >
                {m >= 60 ? `${m / 60}h` : `${m}m`}
              </button>
            ))}
            <form
              style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!isValid) return;
                setOpen(false);
                onSnooze(Math.round(parsed));
              }}
            >
              <input
                type="number"
                min={1}
                max={120}
                className="mini-snooze-input num"
                value={customMins}
                onChange={(e) => setCustomMins(e.target.value)}
                aria-label="Custom minutes up to 120"
              />
              <button
                type="submit"
                className="mini-btn-xs filled"
                disabled={!isValid}
              >
                Set
              </button>
            </form>
          </div>
        </div>
      );
    }

    return (
      <div
        className="mini-prompt-banner mini-no-drag nudge-blink"
        role="alertdialog"
        aria-label="Idle blink nudge"
        data-idle-nudge-card="true"
        onMouseEnter={() => onHoverChange?.(true)}
        onMouseLeave={() => onHoverChange?.(false)}
        onClick={(e) => {
          if (isInteractiveNudgeControl(e.target)) return;
          onDismiss();
        }}
      >
        <div className="mini-prompt-top">
          <span className="mini-prompt-heading">
            Blink, then look away for a moment.
          </span>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={onDismiss}
            aria-label="Dismiss nudge"
          >
            <IconX size={13} />
          </button>
        </div>
        <div className="mini-prompt-actions">
          <span className="mini-prompt-sub num" style={{ flex: 1 }}>
            Active {idleMinutes}m untracked
          </span>
          <button
            type="button"
            className="mini-btn-xs"
            onClick={() => setOpen(true)}
          >
            Snooze
          </button>
          <button
            type="button"
            className="mini-btn-xs filled"
            onClick={onStartStudy}
          >
            Start
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        snoozeOpen
          ? 'floating-prompt-card nudge-snooze-paused'
          : 'floating-prompt-card nudge-blink'
      }
      role="status"
      aria-live="polite"
      data-idle-nudge-card="true"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      onClick={(e) => {
        if (snoozeOpen) return;
        if (isInteractiveNudgeControl(e.target)) return;
        onDismiss();
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 className="floating-prompt-title">Blink, then look away for a moment.</h3>
        <button
          type="button"
          className="btn-quiet btn-quiet-sm"
          onClick={() => (snoozeOpen ? setOpen(false) : onDismiss())}
          aria-label={snoozeOpen ? 'Cancel snooze' : 'Dismiss nudge'}
        >
          <IconX size={14} />
        </button>
      </div>

      <p className="floating-prompt-copy num">
        PC active for {idleMinutes}m while timer is idle.
      </p>

      {snoozeOpen ? (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-2)' }}
          data-no-body-dismiss="true"
        >
          <div style={{ display: 'flex', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
            {[15, 30, 60, 120].map((m) => (
              <button
                key={m}
                type="button"
                className="btn-outline-sm num"
                onClick={() => {
                  setOpen(false);
                  onSnooze(m);
                }}
              >
                {m >= 60 ? `${m / 60}h` : `${m}m`}
              </button>
            ))}
          </div>
          <form
            style={{ display: 'flex', gap: 'var(--s-2)', alignItems: 'center' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!isValid) return;
              setOpen(false);
              onSnooze(Math.round(parsed));
            }}
          >
            <input
              type="number"
              min={1}
              max={120}
              className="field-input num"
              style={{ width: 92 }}
              value={customMins}
              onChange={(e) => setCustomMins(e.target.value)}
            />
            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
              min (max 120)
            </span>
            <button
              type="submit"
              className="btn-primary-sm"
              disabled={!isValid}
            >
              Snooze
            </button>
            <button
              type="button"
              className="btn-quiet btn-quiet-sm"
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
          </form>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={onStartStudy}
          >
            Start focus
          </button>
          <button
            type="button"
            className="btn-outline-sm"
            onClick={() => setOpen(true)}
          >
            Snooze
          </button>
          <button
            type="button"
            className="btn-quiet btn-quiet-sm"
            onClick={onDismiss}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
};

export default IdleNudgePrompt;
