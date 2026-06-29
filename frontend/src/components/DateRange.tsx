import { CSSProperties, useEffect, useState } from 'react';

/**
 * DateRange — effective_from / effective_to picker used by the rule editor.
 *
 * Validates (in order):
 *  - both inputs accept ISO date (yyyy-mm-dd) or empty (null)
 *  - end date is not strictly before start date (warning, non-blocking)
 *  - reports error code DSL_INVALID_RANGE when range is inverted (only when
 *    both ends are set; partial ranges are allowed during draft editing)
 *
 * Highlights the offending field when the parent passes `highlightedField`,
 * enabling the LintPanel "click-to-jump" affordance.
 */

export interface DateRangeProps {
  from: string | null;
  to: string | null;
  onChange: (next: { from: string | null; to: string | null }) => void;
  /** When set, the matching input gets the warning highlight ring. */
  highlightedField?: string | null;
  /** Optional ref-callback registry to support parent scroll-into-view. */
  registerRef?: (key: string, el: HTMLInputElement | null) => void;
  /** Localised labels; defaults to Chinese. */
  fromLabel?: string;
  toLabel?: string;
  testId?: string;
}

const wrapStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: '0.5rem',
};

const rowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.25rem',
};

const labelStyle: CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#374151',
};

const inputStyle: CSSProperties = {
  padding: '0.375rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 4,
  fontSize: '0.8125rem',
  fontFamily: 'inherit',
};

const inputHighlight: CSSProperties = {
  ...inputStyle,
  borderColor: '#f59e0b',
  background: '#fffbeb',
};

const hintStyle: CSSProperties = {
  fontSize: '0.6875rem',
  color: '#dc2626',
  marginTop: 2,
};

export interface DateRangeValidation {
  ok: boolean;
  /** Path-like identifier: 'effective_from' or 'effective_to'. */
  path?: 'effective_from' | 'effective_to';
  message?: string;
}

export function validateDateRange(
  from: string | null,
  to: string | null,
): DateRangeValidation {
  if (from && to && from > to) {
    return {
      ok: false,
      path: 'effective_from',
      message: '生效起始日期不能晚于结束日期',
    };
  }
  return { ok: true };
}

export function DateRange({
  from,
  to,
  onChange,
  highlightedField,
  registerRef,
  fromLabel = '生效起始 (effective_from)',
  toLabel = '生效结束 (effective_to)',
  testId = 'date-range',
}: DateRangeProps) {
  // Track draft locally so the user can clear the field mid-edit without
  // triggering an upstream null; we only call onChange when the value
  // stabilises (i.e. the date string is well-formed).
  const [draftFrom, setDraftFrom] = useState(from ?? '');
  const [draftTo, setDraftTo] = useState(to ?? '');

  useEffect(() => {
    setDraftFrom(from ?? '');
  }, [from]);

  useEffect(() => {
    setDraftTo(to ?? '');
  }, [to]);

  const v = validateDateRange(from, to);

  const commit = (kind: 'from' | 'to', raw: string) => {
    const next = raw.trim();
    if (!next) {
      onChange({ from: kind === 'from' ? null : from, to: kind === 'to' ? null : to });
      return;
    }
    // ISO yyyy-mm-dd validation
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) {
      // Ignore partial input — keep upstream value, restore draft on blur.
      return;
    }
    onChange({ from: kind === 'from' ? next : from, to: kind === 'to' ? next : to });
  };

  return (
    <div style={wrapStyle} data-testid={testId} role="group" aria-label="生效日期区间">
      <div style={rowStyle}>
        <label style={labelStyle}>{fromLabel}</label>
        <input
          ref={(el) => registerRef?.('effective_from', el)}
          style={highlightedField === 'effective_from' ? inputHighlight : inputStyle}
          type="date"
          value={draftFrom}
          onChange={(e) => setDraftFrom(e.target.value)}
          onBlur={(e) => commit('from', e.target.value)}
          aria-label={fromLabel}
          data-testid={testId ? `${testId}-from` : undefined}
        />
      </div>
      <div style={rowStyle}>
        <label style={labelStyle}>{toLabel}</label>
        <input
          ref={(el) => registerRef?.('effective_to', el)}
          style={highlightedField === 'effective_to' ? inputHighlight : inputStyle}
          type="date"
          value={draftTo}
          onChange={(e) => setDraftTo(e.target.value)}
          onBlur={(e) => commit('to', e.target.value)}
          aria-label={toLabel}
          data-testid={testId ? `${testId}-to` : undefined}
        />
        {!v.ok && v.message && (
          <div style={hintStyle} role="alert" data-testid={`${testId}-invalid-hint`}>
            ⚠ {v.message}
          </div>
        )}
      </div>
    </div>
  );
}