/**
 * DSL types — must match shared/dsl/* contracts from backend.
 *
 * The DSL is a restricted JSONLogic subset: operators and function calls are
 * constrained to a whitelist (see DSL_OPERATORS / DSL_FUNCTIONS).
 *
 * A rule body has a top-level structure:
 *   {
 *     id, name, category, severity, target_codes[], target_departments[],
 *     effective_from, effective_to, requires_signoff,
 *     knowledge_source, knowledge_version,
 *     when: ExprNode,        // evaluated against {drug, dose, department, patient}
 *     then: { verdict, message_template }
 *   }
 *
 * `when` is either:
 *   - { op: 'literal', value }                       -- constant
 *   - { op: 'var', path }                            -- context lookup, e.g. 'patient.age'
 *   - { op: '<op>', args: ExprNode[] }               -- operator call
 *   - { op: 'call', name, args: ExprNode[] }         -- whitelisted function call
 *   - { op: 'and' | 'or' | 'not', args: ExprNode[] } -- logical shortcut
 */

/**
 * A typed expression node. Use `op` as a discriminator; the helpers below
 * narrow the type for the most common cases (literal, var, call, branch).
 */
export type ExprNode =
  | { op: 'literal'; value: string | number | boolean | null }
  | { op: 'var'; path: string }
  | { op: 'call'; name: string; args: ExprNode[] }
  | { op: 'and' | 'or' | 'not'; args: ExprNode[] }
  | { op: string; args: ExprNode[] };

/**
 * Type guard: a node carries an `args` array (call / and / or / not /
 * generic operator with args).
 */
export function isBranchable(node: ExprNode): node is { op: string; args: ExprNode[] } {
  return 'args' in node && Array.isArray((node as { args: unknown }).args);
}

/**
 * Type guard for the literal node.
 */
export function isLiteral(
  node: ExprNode,
): node is { op: 'literal'; value: string | number | boolean | null } {
  return node.op === 'literal';
}

/**
 * Type guard for the var node.
 */
export function isVar(node: ExprNode): node is { op: 'var'; path: string } {
  return node.op === 'var';
}

/**
 * Type guard for the call node.
 */
export function isCall(node: ExprNode): node is { op: 'call'; name: string; args: ExprNode[] } {
  return node.op === 'call';
}

/**
 * Verdict enum mirrors rule.json schema. Stored verbatim in `then.verdict`.
 */
export type DslVerdict = 'pass' | 'warn' | 'block' | 'info';

/**
 * `then` branch — what to do when `when` evaluates to true.
 */
export interface DslThen {
  verdict: DslVerdict;
  message_template: string;
}

/**
 * Full rule body (the editor works on this shape).
 */
export interface RuleBody {
  id: string;
  name: string;
  category: string;
  severity: DslVerdict;
  target_codes: string[];
  target_departments: string[];
  effective_from: string | null;
  effective_to: string | null;
  requires_signoff: boolean;
  knowledge_source: string;
  knowledge_version: string;
  when: ExprNode;
  then: DslThen;
}

/**
 * Whitelisted operators — both `op: '<op>'` form and `op: 'and' | 'or' | 'not'`.
 * Keep in sync with shared/dsl/parser/parse.ts on backend.
 */
export const DSL_OPERATORS: readonly string[] = [
  '==',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'in',
  '!in',
  'and',
  'or',
  'not',
  '+',
  '-',
  'cat',
  'coalesce',
];

/**
 * Whitelisted functions — see shared/dsl/functions/index.ts.
 */
export const DSL_FUNCTIONS: readonly string[] = [
  'has_allergy',
  'in_history',
  'creatinine_clearance',
  'is_pregnant',
  'within_department',
  'age_between',
  'is_liver_compromised',
  'within_trimester',
  'within_age_range',
  'is_restricted_drug',
];

/**
 * Variable paths the editor exposes for `op: 'var'` insertion.
 * Modeled on shared/dsl/schema/rule.json patient_attr / drug / dose / department.
 */
export const DSL_VARIABLES: readonly { path: string; label: string }[] = [
  { path: 'drug.code', label: 'drug.code · 药品编码' },
  { path: 'drug.category', label: 'drug.category · 药品分类' },
  { path: 'drug.severity', label: 'drug.severity · 药品分级' },
  { path: 'dose.value', label: 'dose.value · 剂量数值' },
  { path: 'dose.unit', label: 'dose.unit · 剂量单位' },
  { path: 'dose.per', label: 'dose.per · 给药频次' },
  { path: 'department.code', label: 'department.code · 科室编码' },
  { path: 'patient.age', label: 'patient.age · 年龄' },
  { path: 'patient.weight', label: 'patient.weight · 体重(kg)' },
  { path: 'patient.renal_function', label: 'patient.renal_function · 肾功能' },
  { path: 'patient.hepatic_function', label: 'patient.hepatic_function · 肝功能' },
  { path: 'patient.pregnancy', label: 'patient.pregnancy · 是否妊娠' },
  { path: 'patient.allergy', label: 'patient.allergy · 过敏列表' },
  { path: 'patient.history', label: 'patient.history · 既往史' },
];

/**
 * Result of POST /v1/dsl/validate.
 */
export interface DslValidateResult {
  ok: boolean;
  errors: DslError[];
}

export interface DslError {
  code: string;
  message: string;
  /** Field path within the rule body, e.g. "when" or "when.args[0].name". */
  path?: string;
  /** Severity bucket for UI styling. */
  severity?: 'error' | 'warning' | 'info';
}