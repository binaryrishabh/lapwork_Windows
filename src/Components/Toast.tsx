import React, { useEffect, useRef, useState } from 'react';
import { IconX } from './icons';

export type ToastType = 'success' | 'info' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  durationMs: number;
  action?: ToastAction;
}

type Listener = (toast: ToastItem) => void;

const listeners = new Set<Listener>();
let toastCounter = 0;

export function showToast(
  message: string,
  type: ToastType = 'info',
  options?: ToastOptions,
): void {
  const id = ++toastCounter;
  const durationMs = options?.durationMs ?? 3600;
  const item: ToastItem = {
    id,
    message,
    type,
    durationMs,
    ...(options?.action ? { action: options.action } : {}),
  };
  listeners.forEach((fn) => fn(item));
}

interface ToastCardProps {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}

const ToastCard: React.FC<ToastCardProps> = ({ toast, onDismiss }) => {
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(1);
  const remainingRef = useRef(toast.durationMs);
  const lastTickRef = useRef(Date.now());

  useEffect(() => {
    lastTickRef.current = Date.now();
    if (paused) return;

    const id = window.setInterval(() => {
      const now = Date.now();
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      remainingRef.current = Math.max(0, remainingRef.current - delta);
      setProgress(remainingRef.current / Math.max(1, toast.durationMs));
      if (remainingRef.current <= 0) {
        window.clearInterval(id);
        onDismiss(toast.id);
      }
    }, 50);

    return () => window.clearInterval(id);
  }, [paused, toast.durationMs, toast.id, onDismiss]);

  return (
    <div
      className={`toast ${toast.type === 'error' ? 'is-error' : ''}`}
      role={toast.type === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => {
        lastTickRef.current = Date.now();
        setPaused(false);
      }}
      onFocus={() => setPaused(true)}
      onBlur={() => {
        lastTickRef.current = Date.now();
        setPaused(false);
      }}
    >
      <div className="toast-left">
        <span>{toast.message}</span>
      </div>

      <div className="toast-actions">
        {toast.action && (
          <button
            type="button"
            className="inline-text-action"
            onClick={() => {
              try {
                toast.action?.onClick();
              } finally {
                onDismiss(toast.id);
              }
            }}
          >
            {toast.action.label}
          </button>
        )}
        <button
          type="button"
          className="btn-quiet btn-quiet-sm"
          aria-label="Close notice"
          onClick={() => onDismiss(toast.id)}
        >
          <IconX size={14} />
        </button>
      </div>

      <div
        className="toast-countdown"
        style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress))})` }}
        aria-hidden="true"
      />
    </div>
  );
};

const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onToast: Listener = (toast) => {
      setToasts((prev) => [...prev.slice(-2), toast]);
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
    };
  }, []);

  const dismiss = React.useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div className="toast-container" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
};

export default ToastContainer;
