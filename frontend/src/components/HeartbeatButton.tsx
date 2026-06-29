/**
 * rx-policy-station · HeartbeatButton（任务 36）
 *
 * 手动触发一次心跳测试按钮：
 *   - 调 POST /v1/adapters/:id/heartbeat 刷新 last_heartbeat
 *   - 成功后回调 onSuccess(updatedAdapter)
 *   - 失败时通过 onError(message) 通知（默认走 rxps:toast:error 全局提示）
 *   - cooldown 5 秒内禁止重复点击，避免误连点
 */

import { CSSProperties, useEffect, useRef, useState } from 'react';
import { Button } from './Button';
import { Spinner } from './Spinner';
import { heartbeatAdapter } from '../api/adapters';
import type { Adapter } from '../types/adapter';

const wrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.375rem',
};

const inlineStatusStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#065f46',
};

const errorStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#b91c1c',
};

const COOLDOWN_MS = 5_000;

export interface HeartbeatButtonProps {
  adapterId: string;
  adapterVendor: string;
  onSuccess?: (updated: Adapter) => void;
  onError?: (message: string) => void;
  size?: 'small' | 'medium';
  'data-testid'?: string;
}

/**
 * HeartbeatButton — 调 POST /v1/adapters/:id/heartbeat 立即刷新心跳。
 * mock-adapter 30s 轮询外可点此按钮立即同步状态，便于信息科自测。
 */
export function HeartbeatButton({
  adapterId,
  adapterVendor,
  onSuccess,
  onError,
  size = 'small',
  'data-testid': testId,
}: HeartbeatButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const cooldownUntil = useRef<number>(0);
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (cooldownUntil.current === 0) return;
    const id = window.setInterval(() => {
      if (Date.now() >= cooldownUntil.current) {
        cooldownUntil.current = 0;
        forceTick((n) => n + 1);
        window.clearInterval(id);
      } else {
        forceTick((n) => n + 1);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [busy]);

  async function handleClick() {
    setError(null);
    setSuccess(null);
    if (Date.now() < cooldownUntil.current) {
      setError('操作过于频繁，请稍候');
      return;
    }
    setBusy(true);
    try {
      const updated = await heartbeatAdapter(adapterId, {});
      cooldownUntil.current = Date.now() + COOLDOWN_MS;
      const msg = `${adapterVendor} 心跳已更新：${updated.last_heartbeat ?? '—'}`;
      setSuccess(msg);
      onSuccess?.(updated);
    } catch (e: unknown) {
      let msg: string;
      if (e && typeof e === 'object' && 'status' in e && 'message' in e) {
        msg = `心跳失败：${(e as { status: unknown }).status} ${String((e as { message: unknown }).message)}`;
      } else if (e instanceof Error) {
        msg = `心跳失败：${e.message}`;
      } else {
        msg = '心跳失败';
      }
      // surface as ApiError subclass if available (duck-typed for tests)
      setError(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  }

  const inCooldown = Date.now() < cooldownUntil.current;

  return (
    <span style={wrapStyle} data-testid={testId ?? `heartbeat-${adapterId}`}>
      <Button
        type="button"
        size={size}
        variant="secondary"
        onClick={handleClick}
        disabled={busy || inCooldown}
        data-testid={`heartbeat-btn-${adapterId}`}
      >
        {busy ? (
          <>
            <Spinner size={12} inline tone="muted" label="心跳中" />
            心跳中…
          </>
        ) : inCooldown ? (
          '已冷却'
        ) : (
          '心跳测试'
        )}
      </Button>
      {error && (
        <span style={errorStyle} data-testid={`heartbeat-error-${adapterId}`} role="alert">
          {error}
        </span>
      )}
      {!error && success && (
        <span style={inlineStatusStyle} data-testid={`heartbeat-ok-${adapterId}`}>
          {success}
        </span>
      )}
    </span>
  );
}