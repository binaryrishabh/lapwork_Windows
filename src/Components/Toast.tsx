import React, { useEffect, useState, useCallback } from 'react';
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

  const addToast = useCallback((toast: ToastItem) => {
    setToasts((prev) => [...prev.slice(-3), toast]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toast.id));
    }, 3000);
  }, []);

  useEffect(() => {
    addToastFn = addToast;
    return () => {
      addToastFn = null;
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
