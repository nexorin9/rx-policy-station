/**
 * rx-policy-station · workflow/preflight
 *
 * 「Agentic AI」预审 —— 输入待审查规则 + 同 category 现有 active 规则集，
 * 输出结构化提示 {conflicts[], coverage_gaps[], suggestions[]}。
 *
 * MVP 实现（**不**依赖真实 LLM；可拔插 LLM stub）：
 *   1. 冲突检测（deterministic）：
 *      - severity_conflict：同 category + 重叠 target_codes + severity 互斥（block vs pass）
 *      - duplicate_target：同 category + target_codes 完全相同
 *      - category_mismatch：同一 target_code 在不同 category 下 block vs pass 矛盾
 *   2. 跨规则一致性（deterministic，task 23 新增）：
 *      - dose_limit 规则：同一 target_code 在多条规则中 max_dose 不一致
 *      - special_population 规则：同一 target_code 在多条规则中 populations 集合不一致
 *   3. 知识库覆盖率提示（deterministic，task 23 增强）：
 *      - knowledge_source / knowledge_version 缺失 → metadata_missing
 *      - dose_limit 类规则：缺少 KB 关联（推荐 meikang / datong / winning / national）
 *      - 特殊人群类规则：缺少临床指南来源
 *      - 同 category 规则数过少 → coverage_low
 *   4. LLM stub：
 *      - env LLM_PROVIDER = 'stub'（默认）/ 'openai' / 'claude'
 *      - stub 路径返回确定性建议（基于 categories / target_codes 启发）
 *      - LLM 不可用 → 降级 stub，不抛错
 *   5. **仅辅助**：输出永远不阻断 workflow；强类型校验（task 17）才是最终 gate
 *
 * 输出格式：
 *   preflightHintsForRule({candidate, existing}) → {
 *     conflicts: [{ type, path, message, severity, conflicting_versions[] }],
 *     coverage_gaps: [{ type, message, suggestion }],
 *     suggestions: [{ type, message, source: 'deterministic' | 'llm' }],
 *     llm_provider: string,
 *     llm_available: boolean
 *   }
 */

import type { PoolClient } from 'pg';
import { contentAddress } from '@rxps/shared';

// =============================================================================
// 类型定义
// =============================================================================

export type RuleSeverity = 'pass' | 'info' | 'warn' | 'block';
export type RuleCategory =
  | 'antimicrobial_stewardship'
  | 'solvent'
  | 'dose_limit'
  | 'special_population'
  | 'insurance_restriction';

export interface CandidateRuleSummary {
  rule_id?: string;
  version_hash: string;
  category: RuleCategory | string;
  severity: RuleSeverity | string;
  target_codes: string[];
  target_departments?: string[];
  knowledge_source?: string | null;
  knowledge_version?: string | null;
  body?: Record<string, unknown>;
  /**
   * 规则的业务参数（task 23 跨规则一致性用）。
   * 典型字段：dose_limit 类 → { max_dose, unit }
   *           special_population 类 → { populations: string[] }
   *           insurance_restriction 类 → { restriction_type }
   */
  params?: Record<string, unknown> | null;
}

export interface PreflightConflict {
  type:
    | 'severity_conflict'
    | 'duplicate_target'
    | 'category_mismatch'
    | 'consistency_warning'
    | 'cross_rule_dose_inconsistency'
    | 'cross_rule_population_inconsistency';
  path: string;
  message: string;
  severity: 'high' | 'medium' | 'low';
  conflicting_versions?: Array<{ version_hash: string; severity?: string; category?: string }>;
  /** 跨规则一致性用：分歧字段路径（如 'params.max_dose'） */
  field_path?: string;
  /** 跨规则一致性用：分歧值列表 */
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
    | 'empty_target_codes';
  message: string;
  suggestion?: string;
  /** 涉及的具体药品 / 字段（KB 覆盖率告警用） */
  related_drug_codes?: string[];
}

export interface PreflightSuggestion {
  type: 'deterministic' | 'llm';
  message: string;
  source: 'deterministic' | 'llm';
  rule?: string;
}

export interface PreflightHints {
  conflicts: PreflightConflict[];
  coverage_gaps: PreflightCoverageGap[];
  suggestions: PreflightSuggestion[];
  llm_provider: string;
  llm_available: boolean;
  evaluated_at: string;
}

export interface PreflightInput {
  candidate: CandidateRuleSummary;
  /** 同 category 下现有 active 规则列表（已存在 active） */
  existing?: CandidateRuleSummary[];
  /** env override */
  llm_provider?: string;
}

// =============================================================================
// LLM Stub
// =============================================================================

export interface LlmProvider {
  name: string;
  available: boolean;
  generate(args: { candidate: CandidateRuleSummary; existing: CandidateRuleSummary[]; deterministic: { conflicts: PreflightConflict[]; coverage_gaps: PreflightCoverageGap[] } }): Promise<PreflightSuggestion[]>;
}

class StubLlmProvider implements LlmProvider {
  name = 'stub';
  available = true;
  async generate(args: {
    candidate: CandidateRuleSummary;
    existing: CandidateRuleSummary[];
    deterministic: { conflicts: PreflightConflict[]; coverage_gaps: PreflightCoverageGap[] };
  }): Promise<PreflightSuggestion[]> {
    const out: PreflightSuggestion[] = [];

    // 始终保留「确定性建议」前缀，便于人工复核
    out.push({
      type: 'deterministic',
      source: 'deterministic',
      message: `rule candidate hash=${args.candidate.version_hash.slice(0, 12)}… reviewed deterministically (LLM disabled)`,
    });

    // 启发式建议（基于 category）
    const cat = args.candidate.category;
    if (cat === 'special_population' && args.candidate.severity === 'block') {
      out.push({
        type: 'llm',
        source: 'llm',
        message: 'block 级别规则（special_population 类）建议设置 requires_signoff=true（高危药/特殊人群）',
        rule: 'special_population_requires_signoff',
      });
    }
    if (cat === 'antimicrobial_stewardship' && args.candidate.target_codes.length === 0) {
      out.push({
        type: 'llm',
        source: 'llm',
        message: '抗菌药规则 target_codes 应至少包含 1 个药品编码（避免歧义）',
        rule: 'antimicrobial_target_codes_required',
      });
    }
    if (cat === 'dose_limit') {
      out.push({
        type: 'llm',
        source: 'llm',
        message: '剂量上限规则建议附 knowledge_source + knowledge_version 便于审计追溯',
        rule: 'dose_limit_kb_metadata',
      });
    }
    if (args.deterministic.conflicts.length > 0) {
      out.push({
        type: 'llm',
        source: 'llm',
        message: `检测到 ${args.deterministic.conflicts.length} 条冲突，建议人工裁定 severity 一致性`,
        rule: 'conflict_resolution',
      });
    }

    // 跨规则一致性建议（task 23 新增）
    const consistencyConflicts = args.deterministic.conflicts.filter(
      (c) =>
        c.type === 'cross_rule_dose_inconsistency' || c.type === 'cross_rule_population_inconsistency',
    );
    if (consistencyConflicts.length > 0) {
      out.push({
        type: 'llm',
        source: 'llm',
        message: `检测到 ${consistencyConflicts.length} 条跨规则一致性冲突（同一药品在不同规则中 max_dose / populations 不一致）—— 建议先统一阈值再上线，避免临床执行困惑`,
        rule: 'cross_rule_consistency_review',
      });
    }

    // KB 覆盖率建议
    const kbGaps = args.deterministic.coverage_gaps.filter(
      (g) =>
        g.type === 'kb_coverage_gap' ||
        g.type === 'clinical_guideline_missing' ||
        g.type === 'payer_restriction_missing',
    );
    if (kbGaps.length > 0) {
      out.push({
        type: 'llm',
        source: 'llm',
        message: `检测到 ${kbGaps.length} 条知识库 / 医保字段缺失告警（task 16 已对接 meikang / datong / winning / national 占位）—— 关联 KB 后可改善飞检对账材料完整度`,
        rule: 'kb_coverage_attach',
      });
    }

    return out;
  }
}

/** LLM provider 注册表（可拔插） */
const _providers: Record<string, LlmProvider> = {
  stub: new StubLlmProvider(),
  // openai / claude 在 MVP 仅留接口；实际可用时再接
  openai: new StubLlmProvider(), // MVP 不可用，fallback 同 stub
  claude: new StubLlmProvider(),
};

export function registerLlmProvider(name: string, provider: LlmProvider): void {
  _providers[name] = provider;
}

function resolveLlmProvider(name?: string): LlmProvider {
  const envName = name ?? process.env.LLM_PROVIDER ?? 'stub';
  return _providers[envName] ?? _providers.stub!;
}

// =============================================================================
// 确定性预审核心
// =============================================================================

interface DetectArgs {
  candidate: CandidateRuleSummary;
  existing: CandidateRuleSummary[];
}

function detectConflicts({ candidate, existing }: DetectArgs): PreflightConflict[] {
  const out: PreflightConflict[] = [];
  if (!candidate || existing.length === 0) return out;

  // 1) severity_conflict：同 category + 重叠 target_codes 下 severity 互斥（block vs pass）
  const sameCat = existing.filter((e) => e.category === candidate.category);
  const myCodes = new Set(candidate.target_codes);
  for (const e of sameCat) {
    const overlap = e.target_codes.filter((c) => myCodes.has(c));
    if (overlap.length === 0) continue;
    // 同 category + 重叠 code → 若 severity 一边 block 一边 pass → 冲突
    if (isSeverityConflict(candidate.severity, e.severity)) {
      out.push({
        type: 'severity_conflict',
        path: '/severity',
        message: `severity conflict with ${e.version_hash.slice(0, 12)}… in category '${candidate.category}' on codes [${overlap.join(', ')}]: '${candidate.severity}' vs '${e.severity}'`,
        severity: 'high',
        conflicting_versions: [{ version_hash: e.version_hash, severity: String(e.severity), category: String(e.category) }],
      });
    }
  }

  // 2) duplicate_target：完全相同的 target_codes + 同 category（不同 rule_id）
  for (const e of sameCat) {
    if (e.version_hash === candidate.version_hash) continue;
    if (sameSet(e.target_codes, candidate.target_codes)) {
      out.push({
        type: 'duplicate_target',
        path: '/target_codes',
        message: `duplicate target_codes with ${e.version_hash.slice(0, 12)}… in category '${candidate.category}': [${candidate.target_codes.join(', ')}]`,
        severity: 'medium',
        conflicting_versions: [{ version_hash: e.version_hash, severity: String(e.severity), category: String(e.category) }],
      });
    }
  }

  // 3) category_mismatch：同一 target_code 在不同 category 下矛盾（启发式）
  const otherCat = existing.filter((e) => e.category !== candidate.category);
  for (const e of otherCat) {
    const overlap = e.target_codes.filter((c) => myCodes.has(c));
    if (overlap.length > 0 && e.severity === 'block' && candidate.severity === 'pass') {
      out.push({
        type: 'category_mismatch',
        path: '/category',
        message: `target codes [${overlap.join(', ')}] also covered by category '${e.category}' as block, but candidate is pass`,
        severity: 'low',
        conflicting_versions: [{ version_hash: e.version_hash, severity: String(e.severity), category: String(e.category) }],
      });
    }
  }

  return out;
}

function detectCoverageGaps({ candidate, existing }: DetectArgs): PreflightCoverageGap[] {
  const out: PreflightCoverageGap[] = [];

  // 1) knowledge metadata 缺失
  if (!candidate.knowledge_source || candidate.knowledge_source === '') {
    out.push({
      type: 'knowledge_missing',
      message: 'candidate rule missing knowledge_source (e.g. meikang / datong / winning / national)',
      suggestion: 'set knowledge_source + knowledge_version for audit traceability',
    });
  }
  if (candidate.knowledge_source && !candidate.knowledge_version) {
    out.push({
      type: 'metadata_missing',
      message: 'knowledge_version missing while knowledge_source is set',
      suggestion: 'set knowledge_version (e.g. v2026.06) for audit reproducibility',
    });
  }

  // 2) KB 覆盖率提示（task 23 增强：按 category 类别判定）
  //    dose_limit 缺少知识库关联 → dose 数据无据可查
  if (candidate.category === 'dose_limit' && (!candidate.knowledge_source || candidate.knowledge_source === '')) {
    out.push({
      type: 'kb_coverage_gap',
      message: `dose_limit rule for codes [${candidate.target_codes.join(', ') || '∅'}] has no knowledge_source — 剂量阈值将无据可查`,
      suggestion:
        '建议关联 meikang / datong / winning / national 知识库（task 16）并在 rules.json 中注明 KB 版本号',
      related_drug_codes: candidate.target_codes,
    });
  }

  //    special_population 缺少临床指南来源
  if (candidate.category === 'special_population' && (!candidate.knowledge_source || candidate.knowledge_source === '')) {
    out.push({
      type: 'clinical_guideline_missing',
      message: `special_population rule for codes [${candidate.target_codes.join(', ') || '∅'}] has no clinical guideline source`,
      suggestion: '建议在 knowledge_source 注明「说明书 / 临床路径 / 妊娠哺乳期用药指南」等参考来源',
      related_drug_codes: candidate.target_codes,
    });
  }

  //    insurance_restriction 缺少医保限用字段
  if (candidate.category === 'insurance_restriction') {
    const params = (candidate.params ?? {}) as Record<string, unknown>;
    const hasRestriction = params.restriction_type !== undefined && params.restriction_type !== '';
    if (!hasRestriction) {
      out.push({
        type: 'payer_restriction_missing',
        message: 'insurance_restriction rule missing params.restriction_type（限级 / 限病种 / 限医院级别）',
        suggestion: 'set params.restriction_type 便于医保对账与申诉材料生成',
        related_drug_codes: candidate.target_codes,
      });
    }
  }

  //    target_codes 为空（dose_limit / insurance_restriction 必填）
  if (
    (candidate.category === 'dose_limit' || candidate.category === 'insurance_restriction') &&
    candidate.target_codes.length === 0
  ) {
    out.push({
      type: 'empty_target_codes',
      message: `${candidate.category} rule has empty target_codes — 规则无法定位到具体药品`,
      suggestion: 'add at least 1 drug_code in target_codes',
    });
  }

  // 3) 同 category 规则数量过少（覆盖度低）
  const sameCat = existing.filter((e) => e.category === candidate.category);
  if (sameCat.length === 0 && candidate.severity !== 'block') {
    out.push({
      type: 'coverage_low',
      message: `category '${candidate.category}' has 0 active rules; consider whether the candidate alone is sufficient`,
      suggestion: 'review whether to add at least one department-specific rule for cross-check',
    });
  }

  return out;
}

/**
 * 跨规则一致性检测（task 23 新增）
 *
 * 检查 candidate 与 existing 中同药品（target_code 交集）规则的业务参数一致性。
 * 不区分 category：同一药品出现在 dose_limit / special_population / antibiotic_tier
 * 多种规则中，max_dose / populations / severity 之间应保持自洽。
 *
 * 当前实现：
 *   - dose_limit 规则：同 target_code 在多条规则中 max_dose 不一致 → cross_rule_dose_inconsistency
 *   - special_population 规则：同 target_code 在多条规则中 populations 集合不一致 → cross_rule_population_inconsistency
 *
 * 严重度判定：'high' 当 candidate 与 existing 已有规则 max_dose 差 ≥ 20% 或 populations 完全不交
 */
function detectConsistency({ candidate, existing }: DetectArgs): PreflightConflict[] {
  const out: PreflightConflict[] = [];
  if (!existing || existing.length === 0) return out;

  const myCodes = new Set(candidate.target_codes);
  const candParams = (candidate.params ?? {}) as Record<string, unknown>;

  // ---- 1) dose_limit 一致性 ----
  if (candidate.category === 'dose_limit') {
    const myMax = typeof candParams.max_dose === 'number' ? candParams.max_dose : null;
    const myUnit = typeof candParams.unit === 'string' ? candParams.unit : null;
    if (myMax !== null) {
      const sameCodeDoseRules = existing.filter(
        (e) =>
          e.target_codes.some((c) => myCodes.has(c)) &&
          e.category === 'dose_limit' &&
          e.params !== undefined &&
          e.params !== null,
      );
      const seen = new Map<string, { max: number; unit: string | null; vhash: string }>();
      // 加入 candidate 自身
      for (const code of candidate.target_codes) {
        if (!seen.has(code)) {
          seen.set(code, { max: myMax, unit: myUnit, vhash: candidate.version_hash });
        }
      }
      for (const e of sameCodeDoseRules) {
        const ep = (e.params ?? {}) as Record<string, unknown>;
        const em = typeof ep.max_dose === 'number' ? ep.max_dose : null;
        const eu = typeof ep.unit === 'string' ? ep.unit : null;
        if (em === null) continue;
        for (const code of e.target_codes) {
          if (!myCodes.has(code)) continue;
          const prev = seen.get(code);
          if (prev && (prev.max !== em || (prev.unit ?? null) !== (eu ?? null))) {
            const delta = Math.abs(prev.max - em) / Math.max(prev.max, em);
            out.push({
              type: 'cross_rule_dose_inconsistency',
              path: '/params/max_dose',
              field_path: 'params.max_dose',
              message: `drug ${code}: max_dose differs across rules: ${prev.vhash.slice(0, 12)}… says ${prev.max}${prev.unit ?? ''} vs ${e.version_hash.slice(0, 12)}… says ${em}${eu ?? ''} (delta=${(delta * 100).toFixed(1)}%)`,
              severity: delta >= 0.2 ? 'high' : 'medium',
              conflicting_versions: [
                { version_hash: prev.vhash, severity: undefined, category: 'dose_limit' },
                { version_hash: e.version_hash, severity: String(e.severity), category: String(e.category) },
              ],
              divergent_values: [
                { version_hash: prev.vhash, value: `${prev.max}${prev.unit ?? ''}` },
                { version_hash: e.version_hash, value: `${em}${eu ?? ''}` },
              ],
            });
          } else {
            seen.set(code, { max: em, unit: eu, vhash: e.version_hash });
          }
        }
      }
    }
  }

  // ---- 2) special_population 一致性 ----
  if (candidate.category === 'special_population') {
    const myPops = Array.isArray(candParams.populations)
      ? (candParams.populations as string[]).slice().sort()
      : null;
    if (myPops !== null) {
      const sameCodePopRules = existing.filter(
        (e) =>
          e.target_codes.some((c) => myCodes.has(c)) &&
          e.category === 'special_population' &&
          e.params !== undefined &&
          e.params !== null,
      );
      for (const e of sameCodePopRules) {
        const ep = (e.params ?? {}) as Record<string, unknown>;
        const epPops = Array.isArray(ep.populations)
          ? (ep.populations as string[]).slice().sort()
          : null;
        if (epPops === null) continue;
        const overlap = myPops.filter((p) => epPops.includes(p));
        const disjoint = myPops.length > 0 && epPops.length > 0 && overlap.length === 0;
        if (!sameSet(myPops, epPops)) {
          out.push({
            type: 'cross_rule_population_inconsistency',
            path: '/params/populations',
            field_path: 'params.populations',
            message: `drug ${e.target_codes.filter((c) => myCodes.has(c)).join(', ')}: populations differ across rules: candidate=[${myPops.join(', ')}] vs ${e.version_hash.slice(0, 12)}…=[${epPops.join(', ')}]`,
            severity: disjoint ? 'high' : 'medium',
            conflicting_versions: [
              { version_hash: candidate.version_hash, severity: String(candidate.severity), category: String(candidate.category) },
              { version_hash: e.version_hash, severity: String(e.severity), category: String(e.category) },
            ],
            divergent_values: [
              { version_hash: candidate.version_hash, value: myPops },
              { version_hash: e.version_hash, value: epPops },
            ],
          });
        }
      }
    }
  }

  return out;
}

function isSeverityConflict(a: string, b: string): boolean {
  const set1 = new Set([a, b]);
  // block vs pass 视为硬冲突；block vs warn / warn vs pass 不冲突（多级别并存）
  return set1.has('block') && set1.has('pass');
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = new Set(a);
  for (const x of b) {
    if (!sa.has(x)) return false;
  }
  return true;
}

// =============================================================================
// 主入口
// =============================================================================

/** 主函数：candidate + existing → 预审提示 */
export async function preflightHintsForRule(input: PreflightInput): Promise<PreflightHints> {
  const existing = input.existing ?? [];
  const conflicts = [
    ...detectConflicts({ candidate: input.candidate, existing }),
    ...detectConsistency({ candidate: input.candidate, existing }),
  ];
  const coverage_gaps = detectCoverageGaps({ candidate: input.candidate, existing });

  // deterministic suggestions（始终保留，作为 LLM 不可用降级）
  const detSuggestions: PreflightSuggestion[] = [
    {
      type: 'deterministic',
      source: 'deterministic',
      message: `detected ${conflicts.length} conflict(s) and ${coverage_gaps.length} coverage gap(s) for rule candidate`,
    },
  ];

  // LLM 路径（stub）
  const provider = resolveLlmProvider(input.llm_provider);
  let llmSuggestions: PreflightSuggestion[] = [];
  try {
    llmSuggestions = await provider.generate({
      candidate: input.candidate,
      existing,
      deterministic: { conflicts, coverage_gaps },
    });
  } catch (e) {
    // LLM 不可用：降级 stub 输出空数组（不抛错）
    llmSuggestions = [];
  }

  return {
    conflicts,
    coverage_gaps,
    suggestions: [...detSuggestions, ...llmSuggestions],
    llm_provider: provider.name,
    llm_available: provider.available,
    evaluated_at: new Date().toISOString(),
  };
}

/** 数据库便利函数：从 candidate version_hash 加载现有同 category active 规则集合 */
export async function preflightForVersionHash(
  client: PoolClient,
  version_hash: string,
  opts: { llm_provider?: string } = {},
): Promise<PreflightHints> {
  // 1) 拿 candidate
  const cand = await client.query<{
    version_hash: string;
    rule_id: string;
    body: Record<string, unknown>;
  }>(
    `SELECT version_hash, rule_id, body FROM rule_version WHERE version_hash = $1 LIMIT 1`,
    [version_hash],
  );
  if (cand.rows.length === 0) {
    return {
      conflicts: [],
      coverage_gaps: [
        {
          type: 'metadata_missing',
          message: `version_hash not found: ${version_hash}`,
          suggestion: 'check version_hash / ensure createVersion finished',
        },
      ],
      suggestions: [
        {
          type: 'deterministic',
          source: 'deterministic',
          message: 'candidate version not found; preflight aborted',
        },
      ],
      llm_provider: resolveLlmProvider(opts.llm_provider).name,
      llm_available: false,
      evaluated_at: new Date().toISOString(),
    };
  }
  const c = cand.rows[0]!;
  const body = (c.body ?? {}) as Record<string, unknown>;

  const candidate: CandidateRuleSummary = {
    version_hash: c.version_hash,
    rule_id: c.rule_id,
    category: String(body.category ?? ''),
    severity: String(body.severity ?? ''),
    target_codes: Array.isArray(body.target_codes) ? (body.target_codes as string[]) : [],
    target_departments: Array.isArray(body.target_departments) ? (body.target_departments as string[]) : [],
    knowledge_source: (body.knowledge_source as string | null) ?? null,
    knowledge_version: (body.knowledge_version as string | null) ?? null,
    body,
    params: (body.params as Record<string, unknown> | null) ?? null,
  };

  // 2) 拉同 category active 规则（注意：state 写为 draft/testing/active/retired；task 9 走 state.column）
  // 取 body 中同 category 的全部 active 规则（含 candidate 自身的 rule_id 全部版本）
  const cat = candidate.category;
  if (!cat) {
    return {
      conflicts: [],
      coverage_gaps: [
        {
          type: 'metadata_missing',
          message: 'candidate category missing in body; cannot run preflight',
          suggestion: 'set body.category to one of: antimicrobial_stewardship / solvent / dose_limit / special_population / insurance_restriction',
        },
      ],
      suggestions: [
        {
          type: 'deterministic',
          source: 'deterministic',
          message: 'category required',
        },
      ],
      llm_provider: resolveLlmProvider(opts.llm_provider).name,
      llm_available: true,
      evaluated_at: new Date().toISOString(),
    };
  }

  const existingRows = await client.query<{ version_hash: string; body: Record<string, unknown> }>(
    `SELECT version_hash, body FROM rule_version
       WHERE state = 'active'
         AND version_hash <> $2
         AND (body->>'category') = $1
       ORDER BY created_at DESC LIMIT 50`,
    [cat, version_hash],
  );
  const existing: CandidateRuleSummary[] = existingRows.rows.map((r) => {
    const b = (r.body ?? {}) as Record<string, unknown>;
    return {
      version_hash: r.version_hash,
      category: String(b.category ?? ''),
      severity: String(b.severity ?? ''),
      target_codes: Array.isArray(b.target_codes) ? (b.target_codes as string[]) : [],
      target_departments: Array.isArray(b.target_departments) ? (b.target_departments as string[]) : [],
      knowledge_source: (b.knowledge_source as string | null) ?? null,
      knowledge_version: (b.knowledge_version as string | null) ?? null,
      body: b,
      params: (b.params as Record<string, unknown> | null) ?? null,
    };
  });

  // 跨规则一致性：跨 category 拉取同 target_code 的 active 规则（仅取 candidate target_codes 涉及的药品）
  // 仅在 candidate 有 target_codes 时执行；同 category 模式下 existing 已经足够
  if (candidate.target_codes.length > 0) {
    const codes = candidate.target_codes;
    // 用 unnest(jsonb_array_elements_text(...)) ANY($3::text[]) 做包含查询
    // 一次 DB round-trip；与 PGlite 与真实 pg Pool 均兼容
    const crossCatRows = await client.query<{ version_hash: string; body: Record<string, unknown> }>(
      `SELECT version_hash, body FROM rule_version
         WHERE state = 'active'
           AND version_hash <> $2
           AND (body->>'category') <> $1
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(body->'target_codes') AS elem
             WHERE elem = ANY($3::text[])
           )
         ORDER BY created_at DESC LIMIT 50`,
      [cat, version_hash, codes],
    );
    for (const r of crossCatRows.rows) {
      const b = (r.body ?? {}) as Record<string, unknown>;
      // 跳过已在 existing 里的（防重复）
      if (existing.some((e) => e.version_hash === r.version_hash)) continue;
      existing.push({
        version_hash: r.version_hash,
        category: String(b.category ?? ''),
        severity: String(b.severity ?? ''),
        target_codes: Array.isArray(b.target_codes) ? (b.target_codes as string[]) : [],
        target_departments: Array.isArray(b.target_departments) ? (b.target_departments as string[]) : [],
        knowledge_source: (b.knowledge_source as string | null) ?? null,
        knowledge_version: (b.knowledge_version as string | null) ?? null,
        body: b,
        params: (b.params as Record<string, unknown> | null) ?? null,
      });
    }
  }

  // 3) 计算 content_address 作去重提示
  const content_address = contentAddress(candidate.body ?? {});
  void content_address;

  return await preflightHintsForRule({
    candidate,
    existing,
    llm_provider: opts.llm_provider,
  });
}
