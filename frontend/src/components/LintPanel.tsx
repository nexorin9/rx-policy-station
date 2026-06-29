import { CSSProperties } from 'react';
import { Badge } from './Badge';
import { DslError } from '../types/dsl';

/**
 * LintPanel — renders the result of validateRule (DSL errors / warnings).
 *
 * Each error is clickable: clicking dispatches `onJumpToField(path)` so the
 * parent editor can scroll the relevant form field into view (and flash a
 * focus ring). This is the "field positioning jumps" requirement of task 12.
 *
 * Severity buckets:
 *  - error    → red badge (blocking)
 *  - warning  → amber badge (advisory)
 *  - info     → blue badge (informational, e.g. backend offline notice)
 */

export interface LintPanelProps {
  errors: DslError[];
  onJumpToField?: (path: string) => void;
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
  fontSize: '0.8125rem',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  fontWeight: 600,
  color: '#374151',
  marginBottom: '0.25rem',
};

const itemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '0.5rem',
  padding: '0.5rem 0.625rem',
  borderRadius: 6,
  border: '1px solid #e5e7eb',
  background: '#ffffff',
  cursor: 'pointer',
  transition: 'background 0.15s, border-color 0.15s',
};

const itemSeverity: Record<NonNullable<DslError['severity']>, CSSProperties> = {
  error: { background: '#fef2f2', borderColor: '#fecaca' },
  warning: { background: '#fffbeb', borderColor: '#fde68a' },
  info: { background: '#eff6ff', borderColor: '#bfdbfe' },
};

const pathStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: '0.75rem',
  color: '#6b7280',
  marginTop: 2,
};

const messageStyle: CSSProperties = {
  flex: 1,
  color: '#1f2937',
};

function toneFor(sev: DslError['severity']): 'danger' | 'warning' | 'info' {
  if (sev === 'warning') return 'warning';
  if (sev === 'info') return 'info';
  return 'danger';
}

function severityLabel(sev: DslError['severity']): string {
  if (sev === 'warning') return '警告';
  if (sev === 'info') return '提示';
  return '错误';
}

export function LintPanel({ errors, onJumpToField }: LintPanelProps) {
  const errorCount = errors.filter((e) => !e.severity || e.severity === 'error').length;
  const warningCount = errors.filter((e) => e.severity === 'warning').length;
  const infoCount = errors.filter((e) => e.severity === 'info').length;

  return (
    <div style={wrapStyle} data-testid="lint-panel">
      <div style={headerStyle}>
        <span>实时校验 · Lint</span>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <Badge tone="danger">{errorCount} 错误</Badge>
          <Badge tone="warning">{warningCount} 警告</Badge>
          <Badge tone="info">{infoCount} 提示</Badge>
        </span>
      </div>
      {errors.length === 0 ? (
        <div
          style={{
            padding: '0.5rem 0.75rem',
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            color: '#166534',
            borderRadius: 6,
            fontSize: '0.8125rem',
          }}
        >
          ✓ 无错误，可以继续编辑或保存。
        </div>
      ) : (
        errors.map((e, i) => {
          const sev = e.severity ?? 'error';
          const style = itemSeverity[sev];
          const handleClick = () => {
            if (e.path && onJumpToField) onJumpToField(e.path);
          };
          return (
            <div
              key={i}
              style={{ ...itemStyle, ...style }}
              onClick={handleClick}
              role={e.path && onJumpToField ? 'button' : undefined}
              tabIndex={e.path && onJumpToField ? 0 : undefined}
              onKeyDown={(ev) => {
                if (!e.path || !onJumpToField) return;
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  onJumpToField(e.path);
                }
              }}
              data-testid={`lint-item-${e.code ?? 'err'}-${i}`}
              aria-label={`${severityLabel(sev)}：${e.message}`}
            >
              <Badge tone={toneFor(sev)}>{severityLabel(sev)}</Badge>
              <div style={messageStyle}>
                <div>{e.message}</div>
                {e.path && (
                  <div style={pathStyle}>
                    {e.path}
                    {onJumpToField && (
                      <span style={{ marginLeft: 6, color: '#2563eb' }}>· 点击跳转</span>
                    )}
                  </div>
                )}
                {e.code && (
                  <div style={pathStyle}>code = {e.code}</div>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}