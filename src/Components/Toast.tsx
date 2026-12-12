import React, { useEffect, useState, useCallback, useRef } from 'react';
import { IconAlert, IconCheck, IconInfo } from './icons';

export type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

let toastId = 0;
let addToastFn: ((toast: ToastItem) => void) | null = null;

export function showToast(message: string, type: ToastType = 'info'): void {
  if (addToastFn) {
    addToastFn({ id: ++toastId, message, type });
  }
}

const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const activeToastsRef = useRef<ToastItem[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());

  const addToast = useCallback((toast: ToastItem) => {
    const existing = activeToastsRef.current.find(
      (t) => t.message === toast.message && t.type === toast.type,
    );
    const targetId = existing ? existing.id : toast.id;

    if (existing) {
      const prevTimer = timersRef.current.get(targetId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
    } else {
      const next = [...activeToastsRef.current.slice(-3), toast];
      activeToastsRef.current = next;
      setToasts(next);
    }

    const timer = window.setTimeout(() => {
      timersRef.current.delete(targetId);
      const filtered = activeToastsRef.current.filter((t) => t.id !== targetId);
      activeToastsRef.current = filtered;
      setToasts(filtered);
    }, 3000);
    timersRef.current.set(targetId, timer);
  }, []);

  useEffect(() => {
    addToastFn = addToast;
    return () => {
      addToastFn = null;
      for (const timerId of timersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      timersRef.current.clear();
    };
  }, [addToast]);

  if (toasts.length === 0) return null;

  return (
    <div className="toast-container" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.type}`}>
          <span className="toast-icon">
            {toast.type === 'error' ? (
              <IconAlert size={15} style={{ color: 'var(--accent-danger)' }} />
            ) : toast.type === 'success' ? (
              <IconCheck size={15} style={{ color: 'var(--accent-running)' }} />
            ) : (
              <IconInfo size={15} style={{ color: 'var(--accent-primary)' }} />
            )}
          </span>
          <span className="toast-message">{toast.message}</span>
        </div>
      ))}
    </div>
  );
};

export default ToastContainer;
