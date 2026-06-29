import { useEffect, useState } from 'react';
import { onApiErrorToast, ApiToastDetail } from '../api/client';

interface ToastItem extends ApiToastDetail {
  id: number;
}

/**
 * Subscribes to the global `rxps:toast:error` event stream emitted by
 * `apiRequest`. Toasts auto-dismiss after 5 seconds.
 *
 * The container is fixed at the bottom-right of the viewport so it does
 * not interfere with the AppLayout shell.
 */
export function ErrorToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const unsubscribe = onApiErrorToast((detail) => {
      const id = Date.now() + Math.random();
      setToasts((prev) => [...prev, { ...detail, id }]);
      // Auto-dismiss after 5s.
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5000);
      return () => clearTimeout(timer);
    });
    return unsubscribe;
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="错误提示"
      style={{
        position: 'fixed',
        right: '1rem',
        bottom: '1rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
        zIndex: 100,
        maxWidth: 360,
      }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role="alert"
          data-testid="rxps-error-toast"
          style={{
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#7f1d1d',
            padding: '0.625rem 0.875rem',
            borderRadius: 8,
            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
            fontSize: '0.8125rem',
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'flex-start',
          }}
        >
          <span style={{ fontWeight: 700, marginRight: '0.25rem' }}>
            {t.status > 0 ? `HTTP ${t.status}` : '网络'}
          </span>
          <span style={{ flex: 1 }}>{t.message}</span>
          <button
            type="button"
            onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
            aria-label="关闭"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#7f1d1d',
              cursor: 'pointer',
              padding: 0,
              fontSize: '1rem',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}