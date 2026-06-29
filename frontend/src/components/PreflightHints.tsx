import { CSSProperties } from 'react';
import { Badge } from './Badge';

/**
 * PreflightHints — 渲染后端 /v1/workflow/preflight 的返回结果（task 23）。
 *
 * 设计目标：
 *   - 冲突（高严重度）放顶部，红色 badge 标记
 *   - 覆盖率告警 amber 标记
 *   - 建议（deterministic / llm）蓝色标记
 *   - 全部"仅辅助，不阻断"（advisory）—— 编辑器底部一个柔和提示条
 *   - 后端不可达时展示空状态 + degraded 提示
 *
 * 该组件是 task 23 的一部分，对应 backend preflight.ts 的
 * {conflicts[], coverage_gaps[], suggestions[], llm_provider, llm_available} 输出。
 */

export interface PreflightConflict {
  type:
    | 'severity_conflict'
    | 'duplicate_target'
    | 'category_mismatch'
    | 'consistency_warning'
    | 'cross_rule_dose_inconsistency'
    | 'cross_rule_population_inconsistency'
    | string;
  path?: string;
  message: string;
  severity: 'high' | 'medium' | 'low' | string;
  field_path?: string;
  divergent_values?: Array<{ version_hash: string; value: unknown }>;
}

export interface PreflightCoverageGap {
  type:
    | 'knowledge_missing'
    | 'coverage_low'
    | 'metadata_missing'
    | 'kb_coverage_gap'
    | 'clinical_guideline_missing'
    | 'payer_restriction_missing'
    | 'empty_target_codes'
    | string;
  message: string;
  suggestion?: string;
  related_drug_codes?: string[];
}

export interface PreflightSuggestion {
  type: 'deterministic' | 'llm' | string;
  message: string;
  source: 'deterministic' | 'llm' | string;
  rule?: string;
}

export interface PreflightHints {
  conflicts?: PreflightConflict[];
  coverage_gaps?: PreflightCoverageGap[];
  suggestions?: PreflightSuggestion[];
  llm_provider?: string;
  llm_available?: boolean;
  evaluated_at?: string;
}

export interface PreflightHintsProps {
  hints: PreflightHints | null;
  /** true 表示后端不可达（网络错误 / 路由 404） */
  degraded?: boolean;
}

// ---------------------------------------------------------------------------
// 样式
// ---------------------------------------------------------------------------

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  fontSize: '0.8125rem',
  padding: '0.5rem',
  borderRadius: 6,
  background: '#f9fafb',
  border: '1px solid #e5e7eb',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  fontWeight: 600,
  color: '#374151',
  marginBottom: '0.25rem',
};

const advisoryBannerStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  background: '#f3f4f6',
  border: '1px solid #e5e7eb',
  padding: '0.375rem 0.5rem',
  borderRadius: 4,
};

const sectionTitleStyle: CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#4b5563',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  marginTop: '0.25rem',
};

const itemBaseStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '0.5rem',
  padding: '0.5rem 0.625rem',
  borderRadius: 6,
  border: '1px solid #e5e7eb',
  background: '#ffffff',
};

const conflictItemStyle = (severity: string): CSSProperties => {
  if (severity === 'high') return { ...itemBaseStyle, background: '#fef2f2', borderColor: '#fecaca' };
  if (severity === 'medium') return { ...itemBaseStyle, background: '#fffbeb', borderColor: '#fde68a' };
  return { ...itemBaseStyle, background: '#f9fafb', borderColor: '#e5e7eb' };
};

const gapItemStyle: CSSProperties = {
  ...itemBaseStyle,
  background: '#fffbeb',
  borderColor: '#fde68a',
};

const suggestionItemStyle: CSSProperties = {
  ...itemBaseStyle,
  background: '#eff6ff',
  borderColor: '#bfdbfe',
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

const degradedStyle: CSSProperties = {
  padding: '0.5rem 0.625rem',
  background: '#faf5ff',
  border: '1px solid #e9d5ff',
  color: '#6b21a8',
  borderRadius: 6,
  fontSize: '0.8125rem',
};

// ---------------------------------------------------------------------------
// 标签 / 工具
// ---------------------------------------------------------------------------

const CONFLICT_TYPE_LABEL: Record<string, string> = {
  severity_conflict: '严重度冲突',
  duplicate_target: '重复目标',
  category_mismatch: '类别冲突',
  consistency_warning: '一致性告警',
  cross_rule_dose_inconsistency: '剂量不一致',
  cross_rule_population_inconsistency: '人群不一致',
};

const GAP_TYPE_LABEL: Record<string, string> = {
  knowledge_missing: 'KB 缺失',
  metadata_missing: '元数据缺失',
  coverage_low: '覆盖度低',
  kb_coverage_gap: 'KB 覆盖缺失',
  clinical_guideline_missing: '临床指南缺失',
  payer_restriction_missing: '医保字段缺失',
  empty_target_codes: '目标药品为空',
};

function formatDivergentValues(values?: Array<{ version_hash: string; value: unknown }>): string {
  if (!values || values.length === 0) return '';
  return values
    .map((v) => {
      const hash = v.version_hash.slice(0, 12);
      const val = Array.isArray(v.value) ? `[${v.value.join(', ')}]` : String(v.value);
      return `${hash}… = ${val}`;
    })
    .join('；');
}

function severityTone(severity: string): 'danger' | 'warning' | 'info' {
  if (severity === 'high') return 'danger';
  if (severity === 'medium') return 'warning';
  return 'info';
}

function severityLabel(severity: string): string {
  if (severity === 'high') return '严重';
  if (severity === 'medium') return '中';
  return '轻';
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

export function PreflightHints({ hints, degraded = false }: PreflightHintsProps) {
  // 后端不可达 / hints 为空 → 友好降级
  if (degraded || !hints) {
    return (
      <div style={wrapStyle} data-testid="preflight-hints">
        <div style={headerStyle}>
          <span>预审 · Preflight</span>
          <Badge tone="info">仅辅助</Badge>
        </div>
        <div style={degradedStyle}>
          后端预审不可用 —— 本提示仅作编辑辅助，不会阻断保存。
        </div>
      </div>
    );
  }

  const conflicts = hints.conflicts ?? [];
  const gaps = hints.coverage_gaps ?? [];
  const suggestions = hints.suggestions ?? [];
  const totalCount = conflicts.length + gaps.length;

  return (
    <div style={wrapStyle} data-testid="preflight-hints">
      <div style={headerStyle}>
        <span>预审 · Preflight</span>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          {conflicts.length > 0 && (
            <Badge tone="danger">{conflicts.length} 冲突</Badge>
          )}
          {gaps.length > 0 && <Badge tone="warning">{gaps.length} 告警</Badge>}
          {totalCount === 0 && <Badge tone="success">无冲突</Badge>}
          <Badge tone="info">仅辅助</Badge>
        </span>
      </div>

      <div style={advisoryBannerStyle}>
        预审仅作编辑参考，不阻断保存 / 状态流转。强类型校验（task 17）才是最终 gate。
        {hints.llm_provider && (
          <span style={{ marginLeft: 6 }}>· LLM provider: {hints.llm_provider}</span>
        )}
      </div>

      {/* 冲突 */}
      {conflicts.length > 0 && (
        <>
          <div style={sectionTitleStyle}>冲突 · Conflicts</div>
          {conflicts.map((c, i) => {
            const typeLabel = CONFLICT_TYPE_LABEL[c.type] ?? c.type;
            const divergent = formatDivergentValues(c.divergent_values);
            return (
              <div
                key={`conflict-${i}`}
                style={conflictItemStyle(c.severity)}
                data-testid={`preflight-conflict-${i}`}
              >
                <Badge tone={severityTone(c.severity)}>{severityLabel(c.severity)}</Badge>
                <div style={messageStyle}>
                  <div>
                    <strong>{typeLabel}</strong>：{c.message}
                  </div>
                  {c.field_path && (
                    <div style={pathStyle}>field = {c.field_path}</div>
                  )}
                  {c.path && c.path !== c.field_path && (
                    <div style={pathStyle}>path = {c.path}</div>
                  )}
                  {divergent && <div style={pathStyle}>分歧值：{divergent}</div>}
                </div>
              </div>
            );
          })}
        </>
      )}

      {/* 覆盖率告警 */}
      {gaps.length > 0 && (
        <>
          <div style={sectionTitleStyle}>覆盖率 · Coverage</div>
          {gaps.map((g, i) => {
            const typeLabel = GAP_TYPE_LABEL[g.type] ?? g.type;
            return (
              <div
                key={`gap-${i}`}
                style={gapItemStyle}
                data-testid={`preflight-gap-${i}`}
              >
                <Badge tone="warning">{typeLabel}</Badge>
                <div style={messageStyle}>
                  <div>{g.message}</div>
                  {g.related_drug_codes && g.related_drug_codes.length > 0 && (
                    <div style={pathStyle}>
                      涉及药品：{g.related_drug_codes.join(', ')}
                    </div>
                  )}
                  {g.suggestion && (
                    <div style={{ ...pathStyle, color: '#374151' }}>{g.suggestion}</div>
                  )}
                </div>
              </div>
            );
          })}
        </>
      )}

      {/* 建议 */}
      {suggestions.length > 0 && (
        <>
          <div style={sectionTitleStyle}>建议 · Suggestions</div>
          {suggestions.map((s, i) => (
            <div
              key={`sug-${i}`}
              style={suggestionItemStyle}
              data-testid={`preflight-suggestion-${i}`}
            >
              <Badge tone="info">{s.source === 'llm' ? 'LLM' : 'Det'}</Badge>
              <div style={messageStyle}>
                <div>{s.message}</div>
                {s.rule && <div style={pathStyle}>rule = {s.rule}</div>}
              </div>
            </div>
          ))}
        </>
      )}

      {/* 元信息 */}
      {hints.evaluated_at && (
        <div style={{ ...pathStyle, textAlign: 'right' }}>
          evaluated_at = {hints.evaluated_at}
        </div>
      )}

      {/* 调试辅助：兼容未知字段（静默渲染） */}
      {hints.llm_available === false && (
        <div style={pathStyle}>LLM 不可用，已降级为 stub</div>
      )}
    </div>
  );
}
