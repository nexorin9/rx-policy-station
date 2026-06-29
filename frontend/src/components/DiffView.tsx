import { CSSProperties } from 'react';
import { VersionDiff } from '../types/versioning';

/**
 * DiffView — two-column JSON diff between two rule_version bodies.
 *
 * Bucket colouring:
 *  - added    → green  (only in b)
 *  - removed  → red    (only in a)
 *  - changed  → amber  (before → after)
 *
 * The component is purely presentational; it expects already-flattened
 * diff data from the API (or the stub fallback).
 */

export interface DiffViewProps {
  diff: VersionDiff;
  aLabel?: string;
  bLabel?: string;
}

const wrapStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: '0.75rem',
  fontSize: '0.8125rem',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  padding: '0.5rem 0.625rem',
  background: '#f9fafb',
  borderRadius: 6,
  fontWeight: 600,
  color: '#374151',
  border: '1px solid #e5e7eb',
};

const sectionStyle: CSSProperties = {
  marginTop: '0.75rem',
};

const sectionTitleStyle: CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#6b7280',
  marginBottom: '0.375rem',
  textTransform: 'uppercase',
  letterSpacing: 0.4,
};

const rowStyle = (tone: 'add' | 'remove' | 'change'): CSSProperties => {
  const palette: Record<typeof tone, { bg: string; bd: string; fg: string }> = {
    add: { bg: '#f0fdf4', bd: '#bbf7d0', fg: '#166534' },
    remove: { bg: '#fef2f2', bd: '#fecaca', fg: '#991b1b' },
    change: { bg: '#fffbeb', bd: '#fde68a', fg: '#92400e' },
  };
  const p = palette[tone];
  return {
    padding: '0.5rem 0.625rem',
    borderRadius: 4,
    background: p.bg,
    border: `1px solid ${p.bd}`,
    color: p.fg,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '0.75rem',
    wordBreak: 'break-all',
    marginBottom: 4,
  };
};

const rowMeta: CSSProperties = {
  fontSize: '0.6875rem',
  color: '#6b7280',
  fontFamily: 'inherit',
  marginTop: 2,
};

function format(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function DiffView({
  diff,
  aLabel = '旧版本 (a)',
  bLabel = '新版本 (b)',
}: DiffViewProps) {
  return (
    <div data-testid="diff-view">
      <div style={wrapStyle}>
        <div style={headerStyle}>
          <span>左侧</span>
          <span>{aLabel}</span>
        </div>
        <div style={headerStyle}>
          <span>{bLabel}</span>
          <span>右侧</span>
        </div>
      </div>

      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>新增 (added) · 仅在 b 中出现</div>
        {diff.added.length === 0 ? (
          <div style={{ ...rowStyle('add'), color: '#9ca3af' }}>无</div>
        ) : (
          diff.added.map((path, i) => (
            <div key={i} style={rowStyle('add')} data-testid={`diff-add-${i}`}>
              + {path}
            </div>
          ))
        )}
      </div>

      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>删除 (removed) · 仅在 a 中出现</div>
        {diff.removed.length === 0 ? (
          <div style={{ ...rowStyle('remove'), color: '#9ca3af' }}>无</div>
        ) : (
          diff.removed.map((path, i) => (
            <div key={i} style={rowStyle('remove')} data-testid={`diff-remove-${i}`}>
              − {path}
            </div>
          ))
        )}
      </div>

      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>修改 (changed) · before → after</div>
        {diff.changed.length === 0 ? (
          <div style={{ ...rowStyle('change'), color: '#9ca3af' }}>无</div>
        ) : (
          diff.changed.map((c, i) => (
            <div key={i} style={rowStyle('change')} data-testid={`diff-change-${i}`}>
              ~ {c.path}
              <div style={rowMeta}>
                <span style={{ color: '#991b1b' }}>− {format(c.before)}</span>
                {'  '}
                <span style={{ color: '#166534' }}>+ {format(c.after)}</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}