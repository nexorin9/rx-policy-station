import { ChangeEvent } from 'react';
import {
  RULE_CATEGORIES,
  RULE_CATEGORY_LABEL,
  RULE_SEVERITIES,
  RULE_SEVERITY_LABEL,
  RULE_STATES,
  RULE_STATE_LABEL,
  RuleCategory,
  RuleSeverity,
  RuleState,
} from '../types/rule';

const rowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: '0.75rem',
  alignItems: 'end',
};

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.25rem',
};

const labelStyle: React.CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  fontWeight: 500,
};

const selectStyle: React.CSSProperties = {
  padding: '0.4rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  background: '#ffffff',
};

const inputStyle: React.CSSProperties = {
  padding: '0.4rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  background: '#ffffff',
};

export interface RuleFiltersValue {
  state: RuleState | '';
  category: RuleCategory | '';
  severity: RuleSeverity | '';
  q: string;
}

export interface RuleFiltersProps {
  value: RuleFiltersValue;
  onChange: (next: RuleFiltersValue) => void;
}

export function RuleFilters({ value, onChange }: RuleFiltersProps) {
  const update =
    <K extends keyof RuleFiltersValue>(key: K) =>
    (e: ChangeEvent<HTMLSelectElement | HTMLInputElement>) =>
      onChange({ ...value, [key]: e.target.value as RuleFiltersValue[K] });

  return (
    <div style={rowStyle} data-testid="rule-filters">
      <div style={fieldStyle}>
        <label style={labelStyle}>状态</label>
        <select style={selectStyle} value={value.state} onChange={update('state')}>
          <option value="">全部</option>
          {RULE_STATES.map((s) => (
            <option key={s} value={s}>
              {RULE_STATE_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>类别</label>
        <select style={selectStyle} value={value.category} onChange={update('category')}>
          <option value="">全部</option>
          {RULE_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {RULE_CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>严重度</label>
        <select style={selectStyle} value={value.severity} onChange={update('severity')}>
          <option value="">全部</option>
          {RULE_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {RULE_SEVERITY_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>关键词（名称 / 药品编码 / 科室）</label>
        <input
          type="search"
          style={inputStyle}
          placeholder="例：青霉素 / ICU / 头孢哌酮"
          value={value.q}
          onChange={update('q')}
          data-testid="rule-search-input"
        />
      </div>
    </div>
  );
}
