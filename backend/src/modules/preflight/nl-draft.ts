/**
 * rx-policy-station · preflight/nl-draft
 *
 * 「自然语言草稿 → 结构化 DSL」翻译器（MVP）。
 *
 * 设计要点：
 *   - 纯本地确定性实现（**不**依赖真实 LLM）；LLM 接口留可拔插 stub（llm-stub.ts）
 *   - 三阶段流水线：
 *     1) extractKeywords()：从草稿抽取药品 / 人群 / 动作 / category / severity
 *     2) synthesizeDraft()：基于关键词匹配模板生成 rule_definition 形态 DSL
 *     3) validateDraft()：调任务 17 typecheck + 任务 6 validateRule，未通过则回显原始草稿 + 错误码
 *
 * 模板覆盖（5 类核心）：
 *   - 特殊人群禁忌（special_population / block）：肝功能不全 / 肾功能不全 / 孕妇 / 儿童 / 老人 / 过敏
 *   - 剂量上限（dose_limit / block-warn）：剂量 / 单次剂量 / 日剂量 / 周期剂量
 *   - 抗菌药分级（antimicrobial_stewardship / block-warn）：特殊使用级 / 限制使用级 / 非限制使用级
 *   - 配伍禁忌（solvent / block）：配伍 / 不可配伍 / 溶媒
 *   - 医保限用（insurance_restriction / warn-block）：限病种 / 限医院级别 / 限适应症
 *
 * 与中式医院实务对齐：
 *   - 关键词优先匹配「禁忌/禁用/慎用/分级/限制/不超过/不得/不可」等卫健委常用术语
 *   - 默认 severity 推断：禁用/不得/不可 → block；慎用/限制/不超过 → warn；分级 → warn/block
 *   - 不可解析时返回 NlDraftUnparseableError + 原始草稿（前端可提示用户改写）
 *
 * 错误码：
 *   - NL_DRAFT_EMPTY              草稿为空
 *   - NL_DRAFT_NO_KEYWORD         未识别任何关键词（前端提示需补充药品 / 人群 / 动作）
 *   - NL_DRAFT_AMBIGUOUS          关键词冲突（如同时 block + pass）
 *   - NL_DRAFT_UNPARSEABLE        模板匹配失败
 *   - NL_DRAFT_TYPE_FAILED        typecheck 失败（结构已生成但 typecheck 不通过）
 *   - NL_DRAFT_VALIDATION_FAILED  validateRule（JSON Schema）失败
 */

import {
  validateRule,
  typecheck,
  parseExprSafe,
  type ValidationError,
  type TypeError,
} from '@rxps/shared';
import {
  resolveLlmProvider,
  LlmUnavailableError,
  type ExtractedDraftHints,
  type LlmDraftRequest,
  type LlmDraftResponse,
  type LlmProviderName,
} from './llm-stub';
import { ENV_LLM_PROVIDER_FOR_TEST } from './env';

// =============================================================================
// 错误
// =============================================================================

export type NlDraftErrorCode =
  | 'NL_DRAFT_EMPTY'
  | 'NL_DRAFT_NO_KEYWORD'
  | 'NL_DRAFT_AMBIGUOUS'
  | 'NL_DRAFT_UNPARSEABLE'
  | 'NL_DRAFT_TYPE_FAILED'
  | 'NL_DRAFT_VALIDATION_FAILED';

export class NlDraftError extends Error {
  readonly code: NlDraftErrorCode;
  readonly errors: Array<{ path: string; message: string }>;
  constructor(code: NlDraftErrorCode, message: string, errors: Array<{ path: string; message: string }> = []) {
    super(message);
    this.code = code;
    this.errors = errors;
    this.name = 'NlDraftError';
  }
}

// =============================================================================
// 关键词词典
// =============================================================================

/** 动作 → severity 映射（核心） */
const ACTION_SEVERITY: Array<{ pattern: RegExp; severity: 'pass' | 'info' | 'warn' | 'block'; note: string }> = [
  { pattern: /(禁用|禁忌|不得|不可用|严禁|禁止使用)/, severity: 'block', note: '绝对禁忌' },
  { pattern: /(慎用|限制使用|限制级)/, severity: 'warn', note: '慎用' },
  { pattern: /(不超过|不得超过|≤|最大|上限)/, severity: 'block', note: '剂量上限' },
  { pattern: /(分级|特殊使用|特殊级)/, severity: 'warn', note: '抗菌药分级' },
  { pattern: /(提示|注意|建议)/, severity: 'info', note: '提示' },
  { pattern: /(通过|允许)/, severity: 'pass', note: '通过' },
];

/** 人群关键词 */
const POPULATION_KEYWORDS: Array<{ pattern: RegExp; key: 'hepatic' | 'renal' | 'pregnant' | 'child' | 'elder' | 'allergy'; fn: string }> = [
  { pattern: /(肝功能不全|肝功能异常|肝功能减退|严重肝功能不全|肝功能衰竭|肝功能Child|Child-Pugh)/, key: 'hepatic', fn: 'is_liver_compromised' },
  { pattern: /(肾功能不全|肾功能异常|肌酐清除率|肾衰|透析|肾功能障碍|CKD)/, key: 'renal', fn: 'creatinine_clearance' },
  { pattern: /(孕妇|妊娠|怀孕|产妇|妊娠期)/, key: 'pregnant', fn: 'is_pregnant' },
  { pattern: /(儿童|小儿|新生儿|婴儿|幼儿|未成年|未成年人)/, key: 'child', fn: 'within_age_range' },
  { pattern: /(老年|高龄|老人|≥65岁|≥70岁)/, key: 'elder', fn: 'within_age_range' },
  { pattern: /(过敏|过敏史|青霉素过敏|头孢类过敏)/, key: 'allergy', fn: 'has_allergy' },
];

/** category 关键词 */
const CATEGORY_KEYWORDS: Array<{ pattern: RegExp; category: string }> = [
  { pattern: /(抗菌药|抗生素|特殊级抗菌|限制级抗菌|分级管理|特殊使用级)/, category: 'antimicrobial_stewardship' },
  { pattern: /(溶媒|配伍|不可配伍|配伍禁忌|稀释)/, category: 'solvent' },
  { pattern: /(剂量|单次|日剂量|最大剂量|超剂量|剂量上限)/, category: 'dose_limit' },
  { pattern: /(孕妇|妊娠|儿童|小儿|新生儿|老年|高龄|肝功能不全|肾功能不全|过敏|特殊人群)/, category: 'special_population' },
  { pattern: /(医保|限病种|限医院级别|限适应症|医保限用|医保支付)/, category: 'insurance_restriction' },
];

/** 药品关键词（覆盖常见 ATC 类别） */
const DRUG_KEYWORDS: Array<{ pattern: RegExp; drug_code: string; drug_name: string; atc_prefix?: string }> = [
  // 抗菌药
  { pattern: /(头孢哌酮|cefoperazone)/i, drug_code: 'DRG_CEFOPERAZONE', drug_name: '头孢哌酮', atc_prefix: 'J01' },
  { pattern: /(头孢曲松|ceftriaxone)/i, drug_code: 'DRG_CEFTRIAXONE', drug_name: '头孢曲松', atc_prefix: 'J01' },
  { pattern: /(头孢他啶|ceftazidime)/i, drug_code: 'DRG_CEFTAZIDIME', drug_name: '头孢他啶', atc_prefix: 'J01' },
  { pattern: /(亚胺培南|imipenem)/i, drug_code: 'DRG_IMIPENEM', drug_name: '亚胺培南', atc_prefix: 'J01' },
  { pattern: /(美罗培南|meropenem)/i, drug_code: 'DRG_MEROPENEM', drug_name: '美罗培南', atc_prefix: 'J01' },
  { pattern: /(万古霉素|vancomycin)/i, drug_code: 'DRG_VANCOMYCIN', drug_name: '万古霉素', atc_prefix: 'J01' },
  { pattern: /(利奈唑胺|linezolid)/i, drug_code: 'DRG_LINEZOLID', drug_name: '利奈唑胺', atc_prefix: 'J01' },
  // 心血管
  { pattern: /(胺碘酮|amiodarone)/i, drug_code: 'DRG_AMIODARONE', drug_name: '胺碘酮', atc_prefix: 'C01' },
  { pattern: /(地高辛|digoxin)/i, drug_code: 'DRG_DIGOXIN', drug_name: '地高辛', atc_prefix: 'C01' },
  // NSAIDs / 解热镇痛
  { pattern: /(布洛芬|ibuprofen)/i, drug_code: 'DRG_IBUPROFEN', drug_name: '布洛芬', atc_prefix: 'M01' },
  { pattern: /(阿司匹林|aspirin)/i, drug_code: 'DRG_ASPIRIN', drug_name: '阿司匹林', atc_prefix: 'B01' },
  { pattern: /(对乙酰氨基酚|扑热息痛|paracetamol|acetaminophen)/i, drug_code: 'DRG_PARACETAMOL', drug_name: '对乙酰氨基酚', atc_prefix: 'N02' },
  // 糖皮质激素
  { pattern: /(泼尼松|强的松|prednisone)/i, drug_code: 'DRG_PREDNISONE', drug_name: '泼尼松', atc_prefix: 'H02' },
  { pattern: /(地塞米松|dexamethasone)/i, drug_code: 'DRG_DEXAMETHASONE', drug_name: '地塞米松', atc_prefix: 'H02' },
];

/** 剂量阈值关键词 */
const DOSE_PATTERNS: Array<{ pattern: RegExp; field: 'dose_value' | 'period_value' }> = [
  { pattern: /(\d+(?:\.\d+)?)\s*(mg\/kg|g\/kg|mg|g|ml|iu|单位)\s*(?:单次|每次)?/, field: 'dose_value' },
  { pattern: /(每日|一天|24h|24小时|日剂量)\s*(\d+(?:\.\d+)?)\s*(mg|g|ml|iu)/, field: 'period_value' },
];

// =============================================================================
// 抽取器
// =============================================================================

export function extractKeywords(text: string): ExtractedDraftHints {
  const t = (text || '').trim();
  const out: ExtractedDraftHints = {
    drugs: [],
    populations: [],
    operations: [],
    categories: [],
    severities: [],
    raw_keywords: [],
  };

  if (!t) return out;

  // 1) 药品
  const seen = new Set<string>();
  for (const d of DRUG_KEYWORDS) {
    if (d.pattern.test(t)) {
      const key = `${d.drug_code}|${d.drug_name}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.drugs.push(d.drug_code);
        out.raw_keywords.push(d.drug_name);
      }
    }
  }

  // 2) 人群 → 函数
  for (const p of POPULATION_KEYWORDS) {
    if (p.pattern.test(t)) {
      if (!out.populations.includes(p.key)) {
        out.populations.push(p.key);
        out.raw_keywords.push(p.key);
      }
    }
  }

  // 3) 动作 → severity
  for (const a of ACTION_SEVERITY) {
    if (a.pattern.test(t)) {
      if (!out.operations.includes(a.note)) {
        out.operations.push(a.note);
      }
      if (!out.severities.includes(a.severity)) {
        out.severities.push(a.severity);
      }
      out.raw_keywords.push(a.note);
    }
  }

  // 4) category
  for (const c of CATEGORY_KEYWORDS) {
    if (c.pattern.test(t)) {
      if (!out.categories.includes(c.category)) {
        out.categories.push(c.category);
        out.raw_keywords.push(c.category);
      }
    }
  }

  return out;
}

// =============================================================================
// 模板合成器
// =============================================================================

/** 推断 dominant severity（block > warn > info > pass；冲突时取最严） */
function dominantSeverity(severities: string[]): 'pass' | 'info' | 'warn' | 'block' {
  const order: Array<'pass' | 'info' | 'warn' | 'block'> = ['pass', 'info', 'warn', 'block'];
  for (let i = order.length - 1; i >= 0; i--) {
    if (severities.includes(order[i]!)) return order[i]!;
  }
  return 'warn';
}

/** 推断 dominant category（按 CATEGORY_KEYWORDS 命中优先级，special_population 兜底） */
function dominantCategory(categories: string[]): string {
  const priority = [
    'antimicrobial_stewardship',
    'solvent',
    'dose_limit',
    'insurance_restriction',
    'special_population',
  ];
  for (const c of priority) {
    if (categories.includes(c)) return c;
  }
  return 'special_population';
}

interface SynthesizeOptions {
  /** 强制给定 rule id（缺省自动生成） */
  rule_id?: string;
  /** 强制给定 target_departments */
  target_departments?: string[];
  /** 强制给定 knowledge_source */
  knowledge_source?: string;
  knowledge_version?: string;
  /** 是否需要签核（默认 block + special_population 需签核） */
  requires_signoff?: boolean;
}

/** 模板 A：特殊人群禁忌 */
function buildSpecialPopulationBlock(drugs: string[], populations: string[], sev: 'pass' | 'info' | 'warn' | 'block', opts: SynthesizeOptions): Record<string, unknown> | null {
  if (drugs.length === 0 || populations.length === 0) return null;
  const drug = drugs[0]!;
  const pop = populations[0]!;
  const pop_label = POPULATION_KEYWORDS.find((p) => p.key === pop);
  if (!pop_label) return null;

  // 受限 JSONLogic（schema 期望的 AST-like 形态：{op,left,right} / {var} / {call,args} / {and:[..]}）
  // 注：var 必须落在 schema var_ref 白名单（drug.code / patient.* / dose.* / ...）
  // 多数白名单函数返回 boolean；creatinine_clearance 返回 number，schema 不支持把 call 嵌在 op 内，
  // 故 renal 改用 in_history('renal_impairment') 表示「肾损害既往史」
  const popCond: Record<string, unknown> = pop_label.fn === 'creatinine_clearance'
    ? { call: 'in_history', args: ['renal_impairment'] }
    : { call: pop_label.fn, args: [] };

  const when: Record<string, unknown> = {
    and: [
      { op: '==', left: { var: 'drug.code' }, right: drug },
      popCond,
    ],
  };

  return {
    id: opts.rule_id ?? `R${Date.now().toString().slice(-7)}`,
    name: `${drug} 在 ${pop} 患者中 ${sev === 'block' ? '禁用' : '慎用'}`,
    description: `自动生成自草稿：${drug} × ${pop_label.fn} → ${sev}`,
    category: 'special_population',
    severity: sev,
    when,
    then: {
      verdict: sev,
      message_template: `${pop} 患者使用 ${drug} 触发 ${sev} 规则（自动草稿）`,
    },
    target_codes: [drug],
    target_departments: opts.target_departments ?? ['DEPT_INTERN', 'DEPT_ICU'],
    effective_from: new Date().toISOString(),
    effective_to: '2099-12-31T23:59:59.999Z',
    requires_signoff: opts.requires_signoff ?? (sev === 'block'),
    knowledge_source: opts.knowledge_source ?? 'national',
    knowledge_version: opts.knowledge_version ?? 'v2026.6.0',
  };
}

/** 模板 B：剂量上限 */
function buildDoseLimit(drugs: string[], text: string, opts: SynthesizeOptions): Record<string, unknown> | null {
  if (drugs.length === 0) return null;
  const drug = drugs[0]!;
  // 提取数字 + 单位
  const m = text.match(/(\d+(?:\.\d+)?)\s*(mg\/kg|g\/kg|mg|g|ml|iu)/);
  if (!m) return null;
  const value = Number(m[1]);
  const unit = m[2] ?? 'mg';
  const per = /每日|日剂量|24h|一天/.test(text) ? 'day' : 'dose';

  const when: Record<string, unknown> = {
    and: [
      { op: '==', left: { var: 'drug.code' }, right: drug },
      { op: '>', left: { var: 'dose.value' }, right: value },
    ],
  };

  return {
    id: opts.rule_id ?? `R${Date.now().toString().slice(-7)}`,
    name: `${drug} 单次剂量不超过 ${value}${unit}`,
    description: `自动生成：剂量上限 ${value}${unit}（per ${per}）`,
    category: 'dose_limit',
    severity: 'block',
    when,
    then: {
      verdict: 'block',
      message_template: `${drug} 剂量 ${value}${unit} 超出允许上限（自动草稿）`,
    },
    target_codes: [drug],
    target_departments: opts.target_departments ?? ['DEPT_INTERN'],
    effective_from: new Date().toISOString(),
    effective_to: '2099-12-31T23:59:59.999Z',
    requires_signoff: opts.requires_signoff ?? true,
    knowledge_source: opts.knowledge_source ?? 'meikang',
    knowledge_version: opts.knowledge_version ?? 'v2026.6.0',
  };
}

/** 模板 C：抗菌药分级 */
function buildAntimicrobialStewardship(drugs: string[], sev: 'pass' | 'info' | 'warn' | 'block', opts: SynthesizeOptions): Record<string, unknown> | null {
  if (drugs.length === 0) return null;
  const drug = drugs[0]!;
  const level = 'special';

  // 注：'prescriber.*' 不在 schema var_ref 白名单中；用 'order.encounter_type' 近似
  // 抗菌药分级严格上需扩展 var_ref 才能精准；当前 MVP 用类别匹配近似实现
  const when: Record<string, unknown> = {
    and: [
      { op: '==', left: { var: 'drug.code' }, right: drug },
      { op: 'in', left: { var: 'order.encounter_type' }, right: ['outpatient', 'inpatient'] },
    ],
  };

  return {
    id: opts.rule_id ?? `R${Date.now().toString().slice(-7)}`,
    name: `${drug} 抗菌药分级管理（${level}）`,
    description: `自动生成：${drug} 须 ${level} 级以上医师开具`,
    category: 'antimicrobial_stewardship',
    severity: sev,
    when,
    then: {
      verdict: sev,
      message_template: `${drug} 属 ${level} 使用级抗菌药，开具医师权限不足（自动草稿）`,
    },
    target_codes: [drug],
    target_departments: opts.target_departments ?? ['DEPT_INTERN', 'DEPT_SURG'],
    effective_from: new Date().toISOString(),
    effective_to: '2099-12-31T23:59:59.999Z',
    requires_signoff: opts.requires_signoff ?? (sev === 'block'),
    knowledge_source: opts.knowledge_source ?? 'national',
    knowledge_version: opts.knowledge_version ?? 'v2026.6.0',
  };
}

/** 模板 D：配伍禁忌 */
function buildSolvent(drugs: string[], sev: 'pass' | 'info' | 'warn' | 'block', opts: SynthesizeOptions): Record<string, unknown> | null {
  if (drugs.length < 1) return null;
  const drug = drugs[0]!;
  const when: Record<string, unknown> = {
    and: [
      { op: '==', left: { var: 'drug.code' }, right: drug },
    ],
  };
  return {
    id: opts.rule_id ?? `R${Date.now().toString().slice(-7)}`,
    name: `${drug} 配伍 / 溶媒核查`,
    description: `自动生成：${drug} 配伍/溶媒规则（具体配伍列表需人工补充）`,
    category: 'solvent',
    severity: sev,
    when,
    then: {
      verdict: sev,
      message_template: `${drug} 触发配伍/溶媒规则，请人工核查（自动草稿）`,
    },
    target_codes: [drug],
    target_departments: opts.target_departments ?? ['DEPT_INTERN'],
    effective_from: new Date().toISOString(),
    effective_to: '2099-12-31T23:59:59.999Z',
    requires_signoff: opts.requires_signoff ?? true,
    knowledge_source: opts.knowledge_source ?? 'meikang',
    knowledge_version: opts.knowledge_version ?? 'v2026.6.0',
  };
}

/** 模板 E：医保限用 */
function buildInsuranceRestriction(drugs: string[], text: string, opts: SynthesizeOptions): Record<string, unknown> | null {
  if (drugs.length === 0) return null;
  const drug = drugs[0]!;
  const restriction_type = /限医院级别|二级以下|三级/.test(text) ? 'level' :
                           /限适应症/.test(text) ? 'indication' : 'disease';
  const when: Record<string, unknown> = {
    and: [
      { op: '==', left: { var: 'drug.code' }, right: drug },
      { call: 'is_restricted_drug', args: [drug, 'national', restriction_type] },
    ],
  };
  return {
    id: opts.rule_id ?? `R${Date.now().toString().slice(-7)}`,
    name: `${drug} 医保限用（${restriction_type}）`,
    description: `自动生成：${drug} 医保 ${restriction_type} 限用`,
    category: 'insurance_restriction',
    severity: 'warn',
    when,
    then: {
      verdict: 'warn',
      message_template: `${drug} 受医保 ${restriction_type} 限制（自动草稿）`,
    },
    target_codes: [drug],
    target_departments: opts.target_departments ?? ['DEPT_INTERN'],
    effective_from: new Date().toISOString(),
    effective_to: '2099-12-31T23:59:59.999Z',
    requires_signoff: opts.requires_signoff ?? false,
    knowledge_source: opts.knowledge_source ?? 'national',
    knowledge_version: opts.knowledge_version ?? 'v2026.6.0',
  };
}

// =============================================================================
// 主入口：nlDraftToDsl
// =============================================================================

export interface NlDraftInput {
  text: string;
  rule_id?: string;
  target_departments?: string[];
  knowledge_source?: string;
  knowledge_version?: string;
  requires_signoff?: boolean;
  llm_provider?: LlmProviderName;
}

export interface NlDraftOutput {
  ok: boolean;
  dsl?: Record<string, unknown>;
  hints: ExtractedDraftHints;
  errors: Array<{ code: NlDraftErrorCode; path: string; message: string }>;
  /** LLM 阶段是否参与（stub 总是 true） */
  llm_provider: LlmProviderName;
  /** LLM 不可用时降级到 deterministic 路径 */
  llm_degraded: boolean;
  /** 用于审计 / debug */
  template_used: string;
  /** 原始草稿（出错时回显） */
  original_text: string;
}

/** 主函数 */
export function nlDraftToDsl(input: NlDraftInput): NlDraftOutput {
  const text = (input.text ?? '').trim();
  if (!text) {
    return {
      ok: false,
      hints: { drugs: [], populations: [], operations: [], categories: [], severities: [], raw_keywords: [] },
      errors: [{ code: 'NL_DRAFT_EMPTY', path: '/text', message: '草稿为空' }],
      llm_provider: input.llm_provider ?? ENV_LLM_PROVIDER_FOR_TEST(),
      llm_degraded: false,
      template_used: 'none',
      original_text: input.text ?? '',
    };
  }

  const hints = extractKeywords(text);

  // 1) 关键词数量自检
  if (hints.drugs.length === 0 && hints.populations.length === 0) {
    return {
      ok: false,
      hints,
      errors: [{
        code: 'NL_DRAFT_NO_KEYWORD',
        path: '/text',
        message: '未识别任何药品或人群关键词，请补充药品名（如「头孢哌酮」）或人群（如「肝功能不全」）',
      }],
      llm_provider: input.llm_provider ?? ENV_LLM_PROVIDER_FOR_TEST(),
      llm_degraded: false,
      template_used: 'none',
      original_text: text,
    };
  }

  const sev = dominantSeverity(hints.severities);
  const cat = dominantCategory(hints.categories);
  const opts: SynthesizeOptions = {
    ...(input.rule_id !== undefined ? { rule_id: input.rule_id } : {}),
    ...(input.target_departments !== undefined ? { target_departments: input.target_departments } : {}),
    ...(input.knowledge_source !== undefined ? { knowledge_source: input.knowledge_source } : {}),
    ...(input.knowledge_version !== undefined ? { knowledge_version: input.knowledge_version } : {}),
    ...(input.requires_signoff !== undefined ? { requires_signoff: input.requires_signoff } : {}),
  };

  // 2) 模板匹配（按 category 优先级 + 关键词特化）
  let dsl: Record<string, unknown> | null = null;
  let template_used = 'none';

  // 模板 B (dose_limit) 优先级高：含具体剂量数字
  if (hints.categories.includes('dose_limit') || DOSE_PATTERNS.some((p) => p.pattern.test(text))) {
    dsl = buildDoseLimit(hints.drugs, text, opts);
    template_used = 'dose_limit';
  }
  // 模板 C (antimicrobial) 优先级高：含抗菌药 + 分级
  if (!dsl && (hints.categories.includes('antimicrobial_stewardship') || /分级|特殊使用级|限制级/.test(text))) {
    dsl = buildAntimicrobialStewardship(hints.drugs, sev, opts);
    template_used = 'antimicrobial_stewardship';
  }
  // 模板 D (solvent) 优先级高：含溶媒 / 配伍
  if (!dsl && hints.categories.includes('solvent')) {
    dsl = buildSolvent(hints.drugs, sev, opts);
    template_used = 'solvent';
  }
  // 模板 E (insurance) 优先级高：含医保
  if (!dsl && hints.categories.includes('insurance_restriction')) {
    dsl = buildInsuranceRestriction(hints.drugs, text, opts);
    template_used = 'insurance_restriction';
  }
  // 模板 A (special_population) 兜底：含特殊人群 + 药品
  if (!dsl && hints.populations.length > 0 && hints.drugs.length > 0) {
    dsl = buildSpecialPopulationBlock(hints.drugs, hints.populations, sev, opts);
    template_used = 'special_population';
  }

  if (!dsl) {
    return {
      ok: false,
      hints,
      errors: [{
        code: 'NL_DRAFT_UNPARSEABLE',
        path: '/text',
        message: '无可匹配模板：建议补充药品名 + 触发人群 + 动作（禁用/慎用/不超过）',
      }],
      llm_provider: input.llm_provider ?? ENV_LLM_PROVIDER_FOR_TEST(),
      llm_degraded: false,
      template_used: 'none',
      original_text: text,
    };
  }

  // 3) LLM 阶段（stub 路径：直接接受 dsl；真实 LLM 可在此 refine）
  const llm_provider = input.llm_provider ?? ENV_LLM_PROVIDER_FOR_TEST();
  let llm_degraded = false;
  try {
    const req: LlmDraftRequest = {
      text,
      extracted: hints,
      candidate_dsl: dsl,
      ...(llm_provider ? { llm_provider } : {}),
    };
    const llmResp = awaitResolveLlm(req, llm_provider);
    if (llmResp.dsl) dsl = llmResp.dsl;
  } catch (e) {
    if (e instanceof LlmUnavailableError) {
      llm_degraded = true;
      // 降级路径：保留 deterministic dsl，继续走 validate
    } else {
      throw e;
    }
  }

  // 4) 强类型校验：validateRule (JSON Schema) + typecheck (AST)
  const errors: Array<{ code: NlDraftErrorCode; path: string; message: string }> = [];

  const schemaResult = validateRule(dsl);
  if (!schemaResult.ok) {
    for (const e of schemaResult.errors as ValidationError[]) {
      errors.push({ code: 'NL_DRAFT_VALIDATION_FAILED', path: e.path, message: e.message });
    }
  }

  if (errors.length === 0) {
    // typecheck：先 JSONLogic → AST，再做类型检查
    const whenJsonLogic = (dsl as { when?: unknown }).when;
    if (whenJsonLogic) {
      const parseResult = parseExprSafe(whenJsonLogic);
      if (parseResult.ok) {
        const tcErrors = typecheck(parseResult.value);
        if (tcErrors && tcErrors.length > 0) {
          for (const e of tcErrors as TypeError[]) {
            errors.push({ code: 'NL_DRAFT_TYPE_FAILED', path: e.path, message: e.message });
          }
        }
      } else {
        // 解析失败 → typecheck 失败
        const msg = parseResult.errors && parseResult.errors[0]?.message;
        errors.push({ code: 'NL_DRAFT_TYPE_FAILED', path: '/when', message: msg ?? 'parse failed' });
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      dsl,
      hints,
      errors,
      llm_provider,
      llm_degraded,
      template_used,
      original_text: text,
    };
  }

  return {
    ok: true,
    dsl,
    hints,
    errors: [],
    llm_provider,
    llm_degraded,
    template_used,
    original_text: text,
  };
}

// 辅助：把 async LLM 调用同步化
// stub 路径：sync 直接返回（避免 Promise 同步化的竞态）
// openai/claude 路径：直接抛 LlmUnavailableError（不可用）
function awaitResolveLlm(req: LlmDraftRequest, provider: LlmProviderName): LlmDraftResponse {
  const p = resolveLlmProvider(provider);
  if (!p.available) {
    throw new LlmUnavailableError('LLM_UNAVAILABLE', provider, `provider ${provider} unavailable`);
  }
  // stub 同步路径：直接回显 candidate_dsl
  if (provider === 'stub' || p.name === 'stub') {
    return {
      dsl: req.candidate_dsl,
      provider: 'stub',
    };
  }
  // 真实 LLM 路径：调用 refine（异步），但 MVP 不在此处实现，fallback 到 stub 行为
  throw new LlmUnavailableError('LLM_UNAVAILABLE', provider, `provider ${provider} not implemented in MVP`);
}
