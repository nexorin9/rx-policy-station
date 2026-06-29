import { CSSProperties } from 'react';
import { RuleBody } from '../types/dsl';
import { DslVerdict } from '../types/dsl';
import { MultiSelect } from './MultiSelect';
import { DateRange } from './DateRange';

/**
 * RuleForm — left column of the rule editor.
 *
 * Owns the structured form fields (id / name / category / severity /
 * target_codes / target_departments / effective range / requires_signoff /
 * knowledge source + version).
 *
 * The parent editor owns the `body` state and passes `setField` to flip one
 * key at a time. This component is intentionally "dumb": no async, no
 * persistence — only field rendering + highlight ring.
 */

export interface RuleFormProps {
  body: RuleBody;
  onFieldChange: <K extends keyof RuleBody>(key: K, value: RuleBody[K]) => void;
  /** When the user edits effective_from / effective_to via DateRange. */
  onRangeChange: (next: { from: string | null; to: string | null }) => void;
  /** Field path to highlight (e.g. after lint click-to-jump). */
  highlightedField?: string | null;
  /** Register refs for scroll-into-view focus jumps. */
  registerRef?: (key: string, el: HTMLInputElement | HTMLSelectElement | HTMLDivElement | null) => void;
  /** Disable the rule id field (true when editing existing rule). */
  idDisabled?: boolean;
  testId?: string;
}

const columnStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.75rem',
};

const fieldRowStyle: CSSProperties = {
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
  width: '100%',
};

const inputHighlight: CSSProperties = {
  ...inputStyle,
  borderColor: '#f59e0b',
  background: '#fffbeb',
};

const twoColStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: '0.5rem',
};

const KB_SOURCES: { value: string; label: string }[] = [
  { value: 'meikang', label: '美康 (meikang)' },
  { value: 'datong', label: '大通 (datong)' },
  { value: 'winning', label: '卫宁 (winning)' },
  { value: 'national', label: '国家版 (national)' },
];

const KB_VERSIONS: Record<string, string[]> = {
  meikang: ['v1.4.0', 'v1.4.1', 'v1.4.2'],
  datong: ['v2.0.0', 'v2.1.0', 'v2.1.1'],
  winning: ['v3.0.0', 'v3.0.1'],
  national: ['v2024.06', 'v2024.12', 'v2025.03'],
};

const CATEGORY_OPTIONS: { v: string; l: string }[] = [
  { v: 'antimicrobial_tier', l: '抗菌药分级' },
  { v: 'solvent_compat', l: '溶媒配伍' },
  { v: 'dose_ceiling', l: '剂量上限' },
  { v: 'special_population', l: '特殊人群' },
  { v: 'insurance_restriction', l: '医保限制' },
];

const SEVERITY_OPTIONS: { v: DslVerdict; l: string }[] = [
  { v: 'pass', l: '通过 (pass)' },
  { v: 'info', l: '提示 (info)' },
  { v: 'warn', l: '警告 (warn)' },
  { v: 'block', l: '拦截 (block)' },
];

export function fieldHighlightStyle(active: boolean | undefined): CSSProperties {
  return active ? inputHighlight : inputStyle;
}

export function RuleForm({
  body,
  onFieldChange,
  onRangeChange,
  highlightedField,
  registerRef,
  idDisabled,
  testId = 'rule-form',
}: RuleFormProps) {
  return (
    <div style={columnStyle} data-testid={testId}>
      <div style={fieldRowStyle}>
        <label style={labelStyle}>规则 ID</label>
        <input
          ref={(el) => registerRef?.('id', el)}
          style={fieldHighlightStyle(highlightedField === 'id')}
          value={body.id}
          onChange={(e) => onFieldChange('id', e.target.value)}
          disabled={idDisabled}
          placeholder="R0001"
          aria-label="规则 ID"
          data-testid="field-id"
        />
      </div>
      <div style={fieldRowStyle}>
        <label style={labelStyle}>规则名称</label>
        <input
          ref={(el) => registerRef?.('name', el)}
          style={fieldHighlightStyle(highlightedField === 'name')}
          value={body.name}
          onChange={(e) => onFieldChange('name', e.target.value)}
          placeholder="例如：肝功能不全患者慎用头孢哌酮"
          aria-label="规则名称"
          data-testid="field-name"
        />
      </div>
      <div style={twoColStyle}>
        <div style={fieldRowStyle}>
          <label style={labelStyle}>类别 (category)</label>
          <select
            ref={(el) => registerRef?.('category', el)}
            style={fieldHighlightStyle(highlightedField === 'category')}
            value={body.category}
            onChange={(e) => onFieldChange('category', e.target.value)}
            aria-label="规则类别"
            data-testid="field-category"
          >
            {CATEGORY_OPTIONS.map((o) => (
              <option key={o.v} value={o.v}>
                {o.l}
              </option>
            ))}
          </select>
        </div>
        <div style={fieldRowStyle}>
          <label style={labelStyle}>严重度 (severity)</label>
          <select
            ref={(el) => registerRef?.('severity', el)}
            style={fieldHighlightStyle(highlightedField === 'severity')}
            value={body.severity}
            onChange={(e) => onFieldChange('severity', e.target.value as DslVerdict)}
            aria-label="严重度"
            data-testid="field-severity"
          >
            {SEVERITY_OPTIONS.map((o) => (
              <option key={o.v} value={o.v}>
                {o.l}
              </option>
            ))}
          </select>
        </div>
      </div>
      <MultiSelect
        label="目标药品编码 (target_codes)"
        options={[
          { value: 'AMOX_500', label: 'AMOX_500 · 阿莫西林 500mg' },
          { value: 'AMOX_1000', label: 'AMOX_1000 · 阿莫西林 1000mg' },
          { value: 'CEFOP_1G', label: 'CEFOP_1G · 头孢哌酮 1g' },
          { value: 'VANCO_500', label: 'VANCO_500 · 万古霉素 500mg' },
          { value: 'RIBA_100', label: 'RIBA_100 · 利巴韦林 100mg' },
          { value: 'LINEZ_600', label: 'LINEZ_600 · 利奈唑胺 600mg' },
          { value: 'DAPTO_500', label: 'DAPTO_500 · 达托霉素 500mg' },
        ]}
        value={body.target_codes}
        onChange={(v) => onFieldChange('target_codes', v)}
        placeholder="输入药品编码，回车添加"
        ariaLabel="目标药品编码"
        testId="multiselect-target-codes"
      />
      <MultiSelect
        label="目标科室 (target_departments)"
        options={[
          { value: 'ER', label: '急诊科 (ER)' },
          { value: 'ICU', label: '重症医学科 (ICU)' },
          { value: 'INF', label: '感染科 (INF)' },
          { value: 'HEMAT', label: '血液科 (HEMAT)' },
          { value: 'OBS', label: '产科 (OBS)' },
          { value: 'PED', label: '儿科 (PED)' },
          { value: 'GS', label: '普外科 (GS)' },
          { value: 'CARD', label: '心内科 (CARD)' },
          { value: 'NEURO', label: '神经内科 (NEURO)' },
          { value: 'PHARM', label: '药剂科 (PHARM)' },
        ]}
        value={body.target_departments}
        onChange={(v) => onFieldChange('target_departments', v)}
        placeholder="输入科室编码，回车添加"
        ariaLabel="目标科室"
        testId="multiselect-target-departments"
      />
      <DateRange
        from={body.effective_from}
        to={body.effective_to}
        onChange={({ from, to }) => onRangeChange({ from, to })}
        highlightedField={highlightedField}
        registerRef={registerRef}
        testId="date-range"
      />
      <div style={fieldRowStyle}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            checked={body.requires_signoff}
            onChange={(e) => onFieldChange('requires_signoff', e.target.checked)}
            data-testid="field-requires-signoff"
          />
          <span style={labelStyle}>需主任药师人签 (requires_signoff)</span>
        </label>
      </div>
      <div style={twoColStyle}>
        <div style={fieldRowStyle}>
          <label style={labelStyle}>知识库来源 (knowledge_source)</label>
          <select
            ref={(el) => registerRef?.('knowledge_source', el)}
            style={fieldHighlightStyle(highlightedField === 'knowledge_source')}
            value={body.knowledge_source}
            onChange={(e) => {
              onFieldChange('knowledge_source', e.target.value);
              const versions = KB_VERSIONS[e.target.value] ?? [];
              if (versions.length > 0 && !versions.includes(body.knowledge_version)) {
                onFieldChange('knowledge_version', versions[0]);
              }
            }}
            aria-label="知识库来源"
            data-testid="field-knowledge-source"
          >
            {KB_SOURCES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div style={fieldRowStyle}>
          <label style={labelStyle}>知识库版本 (knowledge_version)</label>
          <select
            ref={(el) => registerRef?.('knowledge_version', el)}
            style={fieldHighlightStyle(highlightedField === 'knowledge_version')}
            value={body.knowledge_version}
            onChange={(e) => onFieldChange('knowledge_version', e.target.value)}
            aria-label="知识库版本"
            data-testid="field-knowledge-version"
          >
            {(KB_VERSIONS[body.knowledge_source] ?? []).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

/** Static option lists exposed for unit-test fixtures. */
export const RULE_FORM_KB_SOURCES = KB_SOURCES;
export const RULE_FORM_KB_VERSIONS = KB_VERSIONS;
export const RULE_FORM_CATEGORY_OPTIONS = CATEGORY_OPTIONS;
export const RULE_FORM_SEVERITY_OPTIONS = SEVERITY_OPTIONS;