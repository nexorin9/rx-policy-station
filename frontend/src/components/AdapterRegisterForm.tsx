/**
 * rx-policy-station · AdapterRegisterForm（任务 36）
 *
 * 注册新适配器表单：
 *   - vendor (必填)
 *   - protocol (下拉：fhir / proprietary / hl7v2 / webhook)
 *   - endpoint (URL，必填)
 *   - credentials_ref (可选；只允许 vault:// 或 file:// 引用，不接受明文)
 *   - enabled (默认 true)
 *
 * 提交后调用 onSubmit(input)，由 AdaptersPage 调 registerAdapter()。
 * 校验失败时内联提示，不发起请求。
 */

import { CSSProperties, FormEvent, useState } from 'react';
import { Button } from './Button';
import {
  ADAPTER_PROTOCOLS,
  ADAPTER_PROTOCOL_LABEL,
  type AdapterProtocol,
  type RegisterAdapterInput,
} from '../types/adapter';

const formStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '120px 1fr',
  gap: '0.5rem 0.875rem',
  alignItems: 'center',
};

const labelStyle: CSSProperties = {
  fontSize: '0.8125rem',
  fontWeight: 600,
  color: '#374151',
};

const inputStyle: CSSProperties = {
  padding: '0.375rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 4,
  fontSize: '0.8125rem',
  fontFamily: 'inherit',
  width: '100%',
  boxSizing: 'border-box',
};

const errorStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#b91c1c',
  marginTop: 2,
  gridColumn: '2',
};

const helpStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  marginTop: 2,
  gridColumn: '2',
};

const checkboxRow: CSSProperties = {
  gridColumn: '2',
  display: 'flex',
  alignItems: 'center',
  gap: '0.375rem',
  fontSize: '0.8125rem',
  color: '#374151',
};

const actionsStyle: CSSProperties = {
  gridColumn: '2',
  display: 'flex',
  gap: '0.5rem',
  marginTop: '0.25rem',
};

const REQUIRED: AdapterProtocol[] = ADAPTER_PROTOCOLS;

/**
 * credentials_ref 只能接受 vault:// 或 file:// 引用（绝不接受明文）。
 * 简单正则：必须以 `vault://` 或 `file://` 开头，且至少 1 个非空字符。
 */
const REF_PATTERN = /^(vault|file):\/\/.+/;

export interface AdapterRegisterFormProps {
  onSubmit: (input: RegisterAdapterInput) => Promise<void> | void;
  onCancel?: () => void;
  /** 默认 vendor（可空）。 */
  defaultVendor?: string;
  /** 默认 endpoint（可空）。 */
  defaultEndpoint?: string;
  /** 外部错误（如后端返回 ADAPTER_EXISTS）。 */
  externalError?: string | null;
  /** 提交中 disabled。 */
  busy?: boolean;
  'data-testid'?: string;
}

export function AdapterRegisterForm({
  onSubmit,
  onCancel,
  defaultVendor = '',
  defaultEndpoint = '',
  externalError = null,
  busy = false,
  'data-testid': testId,
}: AdapterRegisterFormProps) {
  const [vendor, setVendor] = useState(defaultVendor);
  const [protocol, setProtocol] = useState<AdapterProtocol>('fhir');
  const [endpoint, setEndpoint] = useState(defaultEndpoint);
  const [credentialsRef, setCredentialsRef] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function validate(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!vendor.trim()) e.vendor = '请填写厂商标识（如 his-east-1）';
    if (!REQUIRED.includes(protocol)) e.protocol = '协议无效';
    if (!endpoint.trim()) e.endpoint = '请填写接入端点 URL';
    else if (!/^https?:\/\//.test(endpoint.trim())) e.endpoint = '端点 URL 必须以 http(s):// 开头';
    if (credentialsRef.trim() && !REF_PATTERN.test(credentialsRef.trim())) {
      e.credentials_ref = '凭证引用必须以 vault:// 或 file:// 开头（不存明文）';
    }
    return e;
  }

  async function handleSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const v = validate();
    setErrors(v);
    if (Object.keys(v).length > 0) return;
    const input: RegisterAdapterInput = {
      vendor: vendor.trim(),
      protocol,
      endpoint: endpoint.trim(),
      credentials_ref: credentialsRef.trim() ? credentialsRef.trim() : null,
      enabled,
    };
    await onSubmit(input);
  }

  return (
    <form onSubmit={handleSubmit} style={formStyle} data-testid={testId ?? 'adapter-register-form'}>
      <label htmlFor="adapter-vendor" style={labelStyle}>
        厂商标识
      </label>
      <input
        id="adapter-vendor"
        data-testid="adapter-vendor-input"
        type="text"
        value={vendor}
        onChange={(e) => setVendor(e.target.value)}
        placeholder="his-east-1"
        style={inputStyle}
        autoComplete="off"
      />
      {errors.vendor && <div style={errorStyle}>{errors.vendor}</div>}

      <label htmlFor="adapter-protocol" style={labelStyle}>
        协议
      </label>
      <select
        id="adapter-protocol"
        data-testid="adapter-protocol-select"
        value={protocol}
        onChange={(e) => setProtocol(e.target.value as AdapterProtocol)}
        style={inputStyle}
      >
        {REQUIRED.map((p) => (
          <option key={p} value={p}>
            {ADAPTER_PROTOCOL_LABEL[p]}
          </option>
        ))}
      </select>

      <label htmlFor="adapter-endpoint" style={labelStyle}>
        端点 URL
      </label>
      <input
        id="adapter-endpoint"
        data-testid="adapter-endpoint-input"
        type="text"
        value={endpoint}
        onChange={(e) => setEndpoint(e.target.value)}
        placeholder="http://his-east-1.local:4011/fhir/MedicationRequest"
        style={inputStyle}
        autoComplete="off"
      />
      {errors.endpoint && <div style={errorStyle}>{errors.endpoint}</div>}
      {!errors.endpoint && (
        <div style={helpStyle}>mock-adapter 默认端口：FHIR=4011，厂商专有=4012</div>
      )}

      <label htmlFor="adapter-credentials" style={labelStyle}>
        凭证引用
      </label>
      <div style={{ gridColumn: '2' }}>
        <input
          id="adapter-credentials"
          data-testid="adapter-credentials-input"
          type="text"
          value={credentialsRef}
          onChange={(e) => setCredentialsRef(e.target.value)}
          placeholder="vault://his-east-1/token"
          style={inputStyle}
          autoComplete="off"
        />
        {errors.credentials_ref && <div style={errorStyle}>{errors.credentials_ref}</div>}
        {!errors.credentials_ref && (
          <div style={helpStyle}>
            仅接受 <code>vault://&lt;path&gt;</code> 或 <code>file://&lt;path&gt;</code> 引用，系统绝不存储明文。
          </div>
        )}
      </div>

      <div style={checkboxRow}>
        <input
          id="adapter-enabled"
          data-testid="adapter-enabled-checkbox"
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <label htmlFor="adapter-enabled">注册后立即启用</label>
      </div>

      {externalError && (
        <div style={errorStyle} role="alert" data-testid="adapter-register-error">
          {externalError}
        </div>
      )}

      <div style={actionsStyle}>
        <Button
          type="submit"
          size="small"
          disabled={busy}
          data-testid="adapter-register-submit"
        >
          {busy ? '注册中…' : '注册适配器'}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" size="small" onClick={onCancel} disabled={busy}>
            取消
          </Button>
        )}
      </div>
    </form>
  );
}