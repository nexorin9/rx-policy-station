/**
 * Domain types — must match backend/shared types where applicable.
 * These are consumed by the API layer and pages.
 */

export type RuleState = 'draft' | 'testing' | 'active' | 'retired';

export const RULE_STATES: RuleState[] = ['draft', 'testing', 'active', 'retired'];

export const RULE_STATE_LABEL: Record<RuleState, string> = {
  draft: '草稿',
  testing: '测试中',
  active: '已上线',
  retired: '已下线',
};

export type RuleSeverity = 'pass' | 'info' | 'warn' | 'block';

export const RULE_SEVERITIES: RuleSeverity[] = ['pass', 'info', 'warn', 'block'];

export const RULE_SEVERITY_LABEL: Record<RuleSeverity, string> = {
  pass: '通过',
  info: '提示',
  warn: '警告',
  block: '拦截',
};

/**
 * Rule categories — these mirror the values allowed in rule.json schema.
 *  - 抗菌药分级 (antimicrobial tier)
 *  - 溶媒配伍 (solvent compatibility)
 *  - 剂量上限 (dose ceiling)
 *  - 特殊人群 (special population)
 *  - 医保限制 (insurance restriction)
 */
export type RuleCategory =
  | 'antimicrobial_tier'
  | 'solvent_compat'
  | 'dose_ceiling'
  | 'special_population'
  | 'insurance_restriction';

export const RULE_CATEGORIES: RuleCategory[] = [
  'antimicrobial_tier',
  'solvent_compat',
  'dose_ceiling',
  'special_population',
  'insurance_restriction',
];

export const RULE_CATEGORY_LABEL: Record<RuleCategory, string> = {
  antimicrobial_tier: '抗菌药分级',
  solvent_compat: '溶媒配伍',
  dose_ceiling: '剂量上限',
  special_population: '特殊人群',
  insurance_restriction: '医保限制',
};

export interface Rule {
  id: string;
  name: string;
  category: RuleCategory;
  severity: RuleSeverity;
  state: RuleState;
  /** Drug codes the rule targets (rule.json: target_codes). */
  target_codes: string[];
  /** Department codes the rule targets (rule.json: target_departments). */
  target_departments: string[];
  effective_from: string | null;
  effective_to: string | null;
  requires_signoff: boolean;
  knowledge_source: string;
  knowledge_version: string;
  /** Hash of the currently-running version. */
  active_version_hash?: string | null;
  author?: string | null;
  reviewer?: string | null;
  created_at: string;
  updated_at: string;
  tags?: string[];
}

export interface ListRulesQuery {
  state?: RuleState;
  category?: RuleCategory;
  severity?: RuleSeverity;
  /** Free-text search over name / target_codes / target_departments. */
  q?: string;
  limit?: number;
  offset?: number;
}

export interface ListRulesResponse {
  items: Rule[];
  total: number;
  limit: number;
  offset: number;
}
