import { CSSProperties, useState } from 'react';

/**
 * MultiSelect — chip-style multi-value picker with a textual input for adding
 * new options. Used for target_codes and target_departments in the rule
 * editor. Whitelist is a hint, not a hard restriction — the user can type
 * new codes (e.g. a new drug code from the knowledge base).
 */

export interface MultiSelectProps {
  label?: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Allow user to type custom codes not in `options`. Default true. */
  allowCustom?: boolean;
  ariaLabel?: string;
  testId?: string;
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
};

const inputRowStyle: CSSProperties = {
  display: 'flex',
  gap: '0.375rem',
};

const inputStyle: CSSProperties = {
  flex: 1,
  padding: '0.375rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 4,
  fontSize: '0.8125rem',
  fontFamily: 'inherit',
};

const chipsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '0.25rem',
  padding: '0.375rem',
  border: '1px solid #e5e7eb',
  borderRadius: 4,
  background: '#f9fafb',
  minHeight: 36,
};

const chipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '0.125rem 0.5rem',
  borderRadius: 999,
  background: '#dbeafe',
  color: '#1e40af',
  fontSize: '0.75rem',
  fontWeight: 500,
};

const chipRemoveStyle: CSSProperties = {
  cursor: 'pointer',
  color: '#1e40af',
  fontWeight: 700,
  background: 'transparent',
  border: 'none',
  padding: 0,
  fontSize: '0.8125rem',
  lineHeight: 1,
};

const labelStyle: CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#374151',
};

export function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder,
  allowCustom = true,
  ariaLabel,
  testId,
}: MultiSelectProps) {
  const [draft, setDraft] = useState('');

  const commit = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    if (value.includes(v)) return;
    onChange([...value, v]);
    setDraft('');
  };

  const remove = (v: string) => {
    onChange(value.filter((x) => x !== v));
  };

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div style={wrapStyle} data-testid={testId}>
      {label && <div style={labelStyle}>{label}</div>}
      <div style={chipsStyle} role="list">
        {value.length === 0 && (
          <span style={{ color: '#9ca3af', fontSize: '0.75rem' }}>（未选择）</span>
        )}
        {value.map((v) => (
          <span key={v} style={chipStyle} role="listitem">
            {v}
            <button
              type="button"
              onClick={() => remove(v)}
              style={chipRemoveStyle}
              aria-label={`移除 ${v}`}
              data-testid={`multiselect-remove-${v}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div style={inputRowStyle}>
        {allowCustom && (
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKey}
            placeholder={placeholder ?? '输入后回车添加'}
            style={inputStyle}
            aria-label={ariaLabel ?? '新增'}
            data-testid={testId ? `${testId}-input` : undefined}
          />
        )}
        {options.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              if (e.target.value) commit(e.target.value);
            }}
            style={{ ...inputStyle, flex: '0 0 auto', minWidth: 140 }}
            aria-label={`${ariaLabel ?? '新增'}（从下拉选择）`}
          >
            <option value="">从下拉选择…</option>
            {options
              .filter((o) => !value.includes(o.value))
              .map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
          </select>
        )}
      </div>
    </div>
  );
}