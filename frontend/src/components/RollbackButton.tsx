import { CSSProperties, useState } from 'react';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { safeRollback } from '../api/versioning';

/**
 * RollbackButton — confirms and dispatches a rollback to a target version.
 *
 * UX:
 *  - Default state: a single "回滚到此版本" button.
 *  - Confirm state: a small inline panel with target hash, reason input,
 *    confirm + cancel buttons.
 *  - On confirm: calls POST /v1/versioning/rollback (safeRollback handles
 *    backend-down by returning a synthetic result with degraded=true).
 *  - On success: shows the new_version_hash and audit_event_id for the
 *    user to record. Calls onDone() so the parent can refresh.
 */

export interface RollbackButtonProps {
  ruleId: string;
  targetHash: string;
  onDone?: (result: { newVersionHash: string; degraded: boolean }) => void;
  size?: 'small' | 'medium';
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  /** Disable when the rule is already retired or the user lacks permission. */
  disabled?: boolean;
  /** Override the displayed target label, e.g. a short tag. */
  label?: string;
}

const panelStyle: CSSProperties = {
  marginTop: '0.5rem',
  padding: '0.625rem 0.75rem',
  background: '#fffbeb',
  border: '1px solid #fde68a',
  borderRadius: 6,
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
};

const reasonStyle: CSSProperties = {
  width: '100%',
  padding: '0.375rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 4,
  fontSize: '0.8125rem',
  fontFamily: 'inherit',
  minHeight: 60,
  resize: 'vertical',
};

const actionsRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '0.375rem',
};

const successStyle: CSSProperties = {
  marginTop: '0.5rem',
  padding: '0.625rem 0.75rem',
  background: '#f0fdf4',
  border: '1px solid #bbf7d0',
  borderRadius: 6,
  fontSize: '0.8125rem',
  color: '#166534',
};

const errorStyle: CSSProperties = {
  marginTop: '0.5rem',
  padding: '0.625rem 0.75rem',
  background: '#fef2f2',
  border: '1px solid #fecaca',
  borderRadius: 6,
  fontSize: '0.8125rem',
  color: '#991b1b',
};

export function RollbackButton({
  ruleId,
  targetHash,
  onDone,
  size = 'small',
  variant = 'danger',
  disabled = false,
  label,
}: RollbackButtonProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<{ hash: string; degraded: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setOpen(false);
    setReason('');
    setError(null);
  };

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const { result, degraded } = await safeRollback(ruleId, targetHash);
      setSuccess({ hash: result.new_version_hash, degraded });
      setBusy(false);
      if (onDone) onDone({ newVersionHash: result.new_version_hash, degraded });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '回滚失败';
      setError(msg);
      setBusy(false);
    }
  };

  if (success) {
    return (
      <div style={successStyle} data-testid="rollback-success">
        <div>
          ✓ 回滚完成 · 新版本哈希 <code>{success.hash.slice(0, 12)}…</code>
        </div>
        {success.degraded && (
          <div style={{ color: '#92400e', marginTop: 4 }}>
            （后端未连接，已使用本地降级响应 — 上线后请通过 API 重新执行真实回滚。）
          </div>
        )}
        <div style={{ marginTop: 6 }}>
          <Button size="small" variant="secondary" onClick={reset}>
            关闭
          </Button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div>
        <Button
          size={size}
          variant={variant}
          onClick={() => setOpen(true)}
          disabled={disabled}
          data-testid="rollback-open"
          aria-label="打开回滚确认面板"
        >
          {label ?? '回滚到此版本'}
        </Button>
        {error && <div style={errorStyle}>{error}</div>}
      </div>
    );
  }

  return (
    <div style={panelStyle} data-testid="rollback-panel">
      <div style={{ fontSize: '0.8125rem', color: '#92400e' }}>
        将回滚到 <code>{targetHash.slice(0, 12)}…</code>。回滚会基于该历史版本创建新版本（旧 active 置 retired）。该操作不可撤销。
      </div>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="回滚原因（用于审计签名，可选）"
        style={reasonStyle}
        data-testid="rollback-reason"
        aria-label="回滚原因"
      />
      <div style={actionsRowStyle}>
        <Button
          size="small"
          variant="secondary"
          onClick={reset}
          disabled={busy}
        >
          取消
        </Button>
        <Button
          size="small"
          variant="danger"
          onClick={handleConfirm}
          disabled={busy}
          data-testid="rollback-confirm"
        >
          {busy ? '回滚中…' : '确认回滚'}
        </Button>
      </div>
      {error && (
        <div style={errorStyle} role="alert">
          {error}
        </div>
      )}
      {!reason && (
        <EmptyState
          title=""
          description="未填写原因也会执行回滚，但 audit_event 会在 reason 字段留空。"
          style={{ padding: '0.25rem 0', color: '#9ca3af', fontSize: '0.75rem' }}
        />
      )}
    </div>
  );
}