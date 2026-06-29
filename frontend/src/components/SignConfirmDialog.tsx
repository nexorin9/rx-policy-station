import { CSSProperties, FormEvent, useEffect, useRef, useState } from 'react';
import { Button } from './Button';
import { SignoffTicket } from '../api/signoff';

/**
 * SignConfirmDialog — confirmation modal for a signoff action.
 *
 * Renders an inline panel (not a true browser dialog) with:
 *   - target ticket summary (rule name + short version hash + author)
 *   - action-specific copy ("将签核通过" / "将驳回" / "将强制下线")
 *   - reason textarea (必填 for reject / forceRetire; 可选 for approve)
 *   - 工号 + 密码 stub fields (always required)
 *   - confirm / cancel buttons
 *
 * The dialog does NOT call the API itself; it forwards reason + password to
 * onConfirm. The parent component is responsible for dispatch + error
 * handling (see SignoffActions).
 */
export type SignConfirmAction = 'approve' | 'reject' | 'forceRetire';

export interface SignConfirmDialogProps {
  ticket: SignoffTicket;
  action: SignConfirmAction;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string, password: string) => void | Promise<void>;
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(15, 23, 42, 0.5)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 100,
};

const panelStyle: CSSProperties = {
  background: '#ffffff',
  borderRadius: 10,
  boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
  width: '100%',
  maxWidth: 480,
  padding: '1.25rem 1.5rem',
  margin: '0 1rem',
};

const headerStyle: CSSProperties = {
  fontSize: '1.05rem',
  fontWeight: 600,
  color: '#0f172a',
  marginBottom: '0.5rem',
};

const subHeaderStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: '#6b7280',
  marginBottom: '0.75rem',
  lineHeight: 1.5,
};

const summaryBoxStyle: CSSProperties = {
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  borderRadius: 6,
  padding: '0.625rem 0.75rem',
  fontSize: '0.8125rem',
  color: '#1f2937',
  marginBottom: '0.875rem',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const labelStyle: CSSProperties = {
  fontSize: '0.8125rem',
  fontWeight: 500,
  color: '#374151',
  marginBottom: '0.25rem',
  display: 'block',
};

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '0.5rem 0.625rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  outline: 'none',
  fontFamily: 'inherit',
};

const textareaStyle: CSSProperties = {
  ...inputStyle,
  minHeight: 70,
  resize: 'vertical',
};

const rowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '0.5rem',
  marginTop: '1rem',
};

const errorStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#991b1b',
  marginTop: 4,
};

function actionTitle(action: SignConfirmAction): string {
  if (action === 'approve') return '签核通过';
  if (action === 'reject') return '驳回签核';
  return '强制下线';
}

function actionBody(action: SignConfirmAction, ticket: SignoffTicket): string {
  if (action === 'approve') {
    return `确认后将签核 ${ticket.rule_name}（v${ticket.short_version_hash}），触发 testing → active 流转。仅作编辑辅助的强类型校验已通过。`;
  }
  if (action === 'reject') {
    return `确认后将驳回 ${ticket.rule_name}（v${ticket.short_version_hash}），版本回到 draft。驳回后作者可重新提交。`;
  }
  return `确认后将强制下线 ${ticket.rule_name}（v${ticket.short_version_hash}）。该操作不可撤销 — 旧 active 规则置 retired，新版本不再生效。`;
}

function reasonRequired(action: SignConfirmAction): boolean {
  // approve 可选；reject / forceRetire 必填（用于审计留痕）
  return action !== 'approve';
}

function reasonPlaceholder(action: SignConfirmAction): string {
  if (action === 'approve') return '签核意见（可选）';
  if (action === 'reject') return '驳回原因（必填）— 例如「知识库版本过期」「与说明书冲突」';
  return '强制下线原因（必填）— 例如「医保目录调整」「临床指南废止」';
}

export function SignConfirmDialog({
  ticket,
  action,
  busy,
  onCancel,
  onConfirm,
}: SignConfirmDialogProps) {
  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const employeeRef = useRef<HTMLInputElement | null>(null);

  // 弹窗打开时聚焦到工号输入；ESC 关闭
  useEffect(() => {
    employeeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!employeeId.trim()) {
      setLocalError('请输入工号');
      return;
    }
    if (!password) {
      setLocalError('请输入密码（演示用 stub）');
      return;
    }
    if (reasonRequired(action) && !reason.trim()) {
      setLocalError('该动作必须填写原因');
      return;
    }
    setLocalError(null);
    void onConfirm(reason.trim(), password);
  };

  return (
    <div style={overlayStyle} role="dialog" aria-modal="true" data-testid={`sign-confirm-${ticket.id}`}>
      <form onSubmit={handleSubmit} style={panelStyle}>
        <div style={headerStyle}>{actionTitle(action)}</div>
        <div style={subHeaderStyle}>{actionBody(action, ticket)}</div>

        <div style={summaryBoxStyle} data-testid={`sign-confirm-summary-${ticket.id}`}>
          <div>
            <strong>规则</strong>：{ticket.rule_name}
          </div>
          <div>
            <strong>作者</strong>：{ticket.author ?? '—'} ·{' '}
            <strong>提交人</strong>：{ticket.requester}
          </div>
          <div>
            <strong>版本哈希</strong>：<code>{ticket.short_version_hash}…</code>
          </div>
          <div>
            <strong>消息</strong>：{ticket.message ?? '—'}
          </div>
        </div>

        <div style={{ marginBottom: '0.625rem' }}>
          <label htmlFor={`emp-${ticket.id}`} style={labelStyle}>
            工号
          </label>
          <input
            id={`emp-${ticket.id}`}
            ref={employeeRef}
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            style={inputStyle}
            placeholder="例如 pharm-chief-001"
            autoComplete="username"
            data-testid={`sign-confirm-emp-${ticket.id}`}
          />
        </div>

        <div style={{ marginBottom: '0.625rem' }}>
          <label htmlFor={`pwd-${ticket.id}`} style={labelStyle}>
            密码
          </label>
          <input
            id={`pwd-${ticket.id}`}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
            placeholder="演示用 stub（任意非空字符串）"
            autoComplete="current-password"
            data-testid={`sign-confirm-pwd-${ticket.id}`}
          />
        </div>

        <div style={{ marginBottom: '0.5rem' }}>
          <label htmlFor={`reason-${ticket.id}`} style={labelStyle}>
            {reasonRequired(action) ? '原因（必填）' : '原因（可选）'}
          </label>
          <textarea
            id={`reason-${ticket.id}`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            style={textareaStyle}
            placeholder={reasonPlaceholder(action)}
            data-testid={`sign-confirm-reason-${ticket.id}`}
          />
        </div>

        {localError && (
          <div style={errorStyle} role="alert" data-testid={`sign-confirm-error-${ticket.id}`}>
            {localError}
          </div>
        )}

        <div style={rowStyle}>
          <Button
            type="button"
            size="medium"
            variant="secondary"
            onClick={onCancel}
            disabled={busy}
            data-testid={`sign-confirm-cancel-${ticket.id}`}
          >
            取消
          </Button>
          <Button
            type="submit"
            size="medium"
            variant={action === 'approve' ? 'primary' : action === 'reject' ? 'secondary' : 'danger'}
            disabled={busy}
            data-testid={`sign-confirm-submit-${ticket.id}`}
          >
            {busy ? '处理中…' : `确认${actionTitle(action)}`}
          </Button>
        </div>
      </form>
    </div>
  );
}
