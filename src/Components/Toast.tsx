import React, { useEffect, useState } from 'react';
import { IconCheck, IconAlert, IconInfo } from './icons';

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
  action?: ToastAction;
}

type Listener = (toast: ToastItem, durationMs: number) => void;

const listeners = new Set<Listener>();
let toastCounter = 0;

export function showToast(
  message: string,
  type: ToastType = 'info',
  options?: ToastOptions,
): void {
  const id = ++toastCounter;
  const durationMs = options?.durationMs ?? 3200;
  const item: ToastItem = {
    id,
    message,
    type,
    ...(options?.action ? { action: options.action } : {}),
  };
  listeners.forEach((fn) => fn(item, durationMs));
}

const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const timers = new Map<number, ReturnType<typeof setTimeout>>();

    const onToast: Listener = (toast, durationMs) => {
      setToasts((prev) => [...prev.slice(-3), toast]);
      const timer = setTimeout(() => {
        timers.delete(toast.id);
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, durationMs);
      timers.set(toast.id, timer);
    };

    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const dismiss = (id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  if (toasts.length === 0) return null;

  return (
    <div className="toast-container" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="toast"
          style={{
            borderColor:
              toast.type === 'success'
                ? 'var(--running-border)'
                : toast.type === 'error'
                  ? 'var(--danger-border)'
                  : undefined,
          }}
        >
          {toast.type === 'success' && (
            <IconCheck
              size={14}
              style={{ color: 'var(--accent-success)', flexShrink: 0 }}
            />
          )}
          {toast.type === 'error' && (
            <IconAlert
              size={14}
              style={{ color: 'var(--accent-danger)', flexShrink: 0 }}
            />
          )}
          {toast.type === 'info' && (
            <IconInfo
              size={14}
              style={{ color: 'var(--accent-primary)', flexShrink: 0 }}
            />
          )}
          <span>{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action-btn"
              onClick={() => {
                try {
                  toast.action?.onClick();
                } finally {
                  dismiss(toast.id);
                }
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
};

export default ToastContainer;
