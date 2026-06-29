import { CSSProperties, useState } from 'react';
import { Button } from './Button';
import { SignConfirmDialog, SignConfirmAction } from './SignConfirmDialog';
import {
  SignoffTicket,
  SignoffActionResult,
  safeApprove,
  safeReject,
  safeForceRetire,
  makeSignatureStub,
} from '../api/signoff';
import { useAuth } from '../auth/AuthProvider';

/**
 * SignoffActions — approve / reject / forceRetire action buttons for a single
 * signoff ticket. Renders three buttons whose visibility is gated by the
 * current user's role:
 *   - approve / reject: signoff role
 *   - forceRetire     : info role
 *
 * UX:
 *   - Default: three buttons in a row (only those permitted are visible).
 *   - On click: opens a SignConfirmDialog with the action's confirmation copy.
 *   - On confirm: dispatches the safe* wrapper; on success the parent is
 *     notified via onDone(result) so the ticket list can refresh.
 *   - On error: an inline error strip displays the message; the action can
 *     be retried.
 *
 * role-based access:
 *   - signoff  → approve + reject
 *   - info     → forceRetire (强制下线) — info 拥有 retire 按钮
 *   - audit    → 只读 / 不可操作
 *   - clinician→ 不能签核别人的工单
 */
export interface SignoffActionsProps {
  ticket: SignoffTicket;
  /** 当某个动作完成后通知父组件；父级可刷新列表。 */
  onDone?: (result: { action: SignConfirmAction; result: SignoffActionResult }) => void;
  /** 当某个动作失败时通知父组件（父级可展示 toast）。 */
  onError?: (err: Error) => void;
  size?: 'small' | 'medium';
  /** 完全只读模式（覆盖 role 判断） */
  readOnly?: boolean;
  /** 同时只允许一个动作进行中（与父组件的"重置"互斥） */
  disabled?: boolean;
}

const rowStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.375rem',
  flexWrap: 'wrap',
};

const errorStyle: CSSProperties = {
  marginTop: '0.5rem',
  padding: '0.5rem 0.625rem',
  background: '#fef2f2',
  border: '1px solid #fecaca',
  borderRadius: 6,
  fontSize: '0.75rem',
  color: '#991b1b',
};

const successStyle: CSSProperties = {
  marginTop: '0.5rem',
  padding: '0.5rem 0.625rem',
  background: '#f0fdf4',
  border: '1px solid #bbf7d0',
  borderRadius: 6,
  fontSize: '0.75rem',
  color: '#166534',
};

export function SignoffActions({
  ticket,
  onDone,
  onError,
  size = 'small',
  readOnly = false,
  disabled = false,
}: SignoffActionsProps) {
  const { user } = useAuth();
  const [pendingAction, setPendingAction] = useState<SignConfirmAction | null>(null);
  const [busy, setBusy] = useState<SignConfirmAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{ action: SignConfirmAction; result: SignoffActionResult } | null>(null);

  const role = user?.role;
  // 角色 → 动作白名单
  const canApprove = !readOnly && !disabled && (role === 'signoff' || role === 'info');
  const canReject = !readOnly && !disabled && (role === 'signoff' || role === 'info');
  const canForceRetire = !readOnly && !disabled && role === 'info';

  // ticket 已不是 pending → 没有任何动作可用
  const ticketClosed = ticket.state !== 'pending';
  const noActionAvailable =
    ticketClosed ||
    (!canApprove && !canReject && !canForceRetire);

  const open = (action: SignConfirmAction) => {
    if (busy) return;
    setError(null);
    setPendingAction(action);
  };

  const cancel = () => {
    if (busy) return;
    setPendingAction(null);
    setError(null);
  };

  const dispatch = async (action: SignConfirmAction, reason: string, password: string) => {
    if (!user) {
      const err = new Error('未登录，无法签核');
      setError(err.message);
      if (onError) onError(err);
      return;
    }
    setBusy(action);
    setError(null);
    const signature = { ...makeSignatureStub(user.employeeId), password };
    try {
      let payload: SignoffActionResult;
      let degraded = false;
      if (action === 'approve') {
        const r = await safeApprove(ticket.id, { reason, signature });
        payload = r.result;
        degraded = r.degraded;
      } else if (action === 'reject') {
        const r = await safeReject(ticket.id, { reason, signature });
        payload = r.result;
        degraded = r.degraded;
      } else {
        const r = await safeForceRetire(ticket.id, { reason, signature });
        payload = r.result;
        degraded = r.degraded;
      }
      // 强制下线时，业务上是 强制下线 + 旧 active → retired；记录到 result.workflow_transition
      const final: SignoffActionResult = degraded
        ? { ...payload, degraded: true }
        : payload;
      setBusy(null);
      setPendingAction(null);
      setLastResult({ action, result: final });
      if (onDone) onDone({ action, result: final });
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      setBusy(null);
      setError(e.message || '签核失败');
      if (onError) onError(e);
    }
  };

  if (noActionAvailable && !lastResult && !error) {
    return (
      <div style={rowStyle} data-testid={`signoff-actions-${ticket.id}`}>
        <span
          style={{ fontSize: '0.75rem', color: '#9ca3af' }}
          data-testid={`signoff-no-actions-${ticket.id}`}
        >
          {ticketClosed ? '已闭环' : '当前角色不可操作'}
        </span>
      </div>
    );
  }

  return (
    <div data-testid={`signoff-actions-${ticket.id}`}>
      <div style={rowStyle}>
        {canApprove && ticket.state === 'pending' && (
          <Button
            size={size}
            variant="primary"
            onClick={() => open('approve')}
            disabled={!!busy}
            data-testid={`signoff-approve-${ticket.id}`}
            aria-label="通过签核"
          >
            通过
          </Button>
        )}
        {canReject && ticket.state === 'pending' && (
          <Button
            size={size}
            variant="secondary"
            onClick={() => open('reject')}
            disabled={!!busy}
            data-testid={`signoff-reject-${ticket.id}`}
            aria-label="驳回签核"
          >
            驳回
          </Button>
        )}
        {canForceRetire && (
          <Button
            size={size}
            variant="danger"
            onClick={() => open('forceRetire')}
            disabled={!!busy}
            data-testid={`signoff-force-retire-${ticket.id}`}
            aria-label="强制下线"
            title="强制下线（仅信息科）"
          >
            强制下线
          </Button>
        )}
      </div>

      {error && (
        <div style={errorStyle} role="alert" data-testid={`signoff-error-${ticket.id}`}>
          {error}
        </div>
      )}
      {lastResult && !error && (
        <div
          style={successStyle}
          role="status"
          data-testid={`signoff-success-${ticket.id}`}
        >
          ✓ 动作 {labelOf(lastResult.action)} 完成 · {lastResult.result.workflow_transition}
          {lastResult.result.degraded && (
            <div style={{ color: '#92400e', marginTop: 4 }}>
              （后端未连接，已使用本地降级响应 — 上线后请重新执行真实签核。）
            </div>
          )}
        </div>
      )}

      {pendingAction && (
        <SignConfirmDialog
          ticket={ticket}
          action={pendingAction}
          busy={busy === pendingAction}
          onCancel={cancel}
          onConfirm={(reason, password) => dispatch(pendingAction, reason, password)}
        />
      )}
    </div>
  );
}

function labelOf(action: SignConfirmAction): string {
  if (action === 'approve') return '通过';
  if (action === 'reject') return '驳回';
  return '强制下线';
}
