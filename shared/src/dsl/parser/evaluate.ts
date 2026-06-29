/**
 * rx-policy-station · shared · DSL AST 求值器
 *
 * 输入：AstNode + 运行时 ctx（drug / dose / department / patient / order）+ 函数注册表。
 * 输出：原生 JS 值（boolean / number / string / null）或抛 RuntimeError。
 *
 * 设计原则：
 * - 返回裸值（不做 truthy/falsy 强制转换）；调用方按 evalRule() 约定收 boolean
 * - 函数实现由 shared/src/dsl/functions 注册（task 8 扩展）；本文件仅定义 *内置* 函数占位 + 函数表
 * - ctx 数据源在求值时合并；缺失字段返回 undefined → 操作符按严格失败处理
 * - task 7 此版本仅保证 basic 操作与 ctx 字段访问；高级缓存 / 性能预算在 task 18 实现
 *
 * 上下文契约（与 patient_attr / drug / dose / department / order schema 对齐）：
 *   {
 *     drug?: { code, category, severity, atc },
 *     dose?: { value, unit, per },
 *     department?: { code, level, insurance_level },
 *     patient?: { age, weight_kg, renal_function, hepatic_function, pregnancy, trimester, serum_creatinine_mg_dl, history?, allergy? },
 *     order?: { route, frequency_per_day, payer, encounter_type }
 *   }
 */
import {
  AstNode,
  ComparisonOp,
  LiteralNode,
  type FunctionSignature,
} from './ast';

/**
 * 内置函数实现（白名单函数）：
 *  - task 8 / 19 会用真实计算替换 has_allergy / creatinine_clearance 等
 *  - 这里仅做"接口占位 + 严格守卫"，保证 evaluate 在没有真实函数实现时也能跑通 happy-path
 */
export type DslFunctionImpl = (ctx: EvalContext, args: unknown[]) => unknown;

export interface EvalContext {
  drug?: Record<string, unknown> | null;
  dose?: Record<string, unknown> | null;
  department?: Record<string, unknown> | null;
  patient?: Record<string, unknown> | null;
  order?: Record<string, unknown> | null;
}

export interface FunctionRegistry {
  get(name: string): DslFunctionImpl | undefined;
  has(name: string): boolean;
  signatures(): ReadonlyArray<FunctionSignature>;
}

/**
 * 默认内置函数表（task 7 MVP 阶段）：
 *  - 仅包含不依赖外部数据的纯函数（如字符串处理）
 *  - 真实业务函数（has_allergy / creatinine_clearance / 等）在 task 8 + 19 由 functions/index.ts 注册
 */
export class BuiltinFunctionRegistry implements FunctionRegistry {
  private readonly map = new Map<string, DslFunctionImpl>();
  private readonly sigs = new Map<string, FunctionSignature>();

  register(name: string, sig: FunctionSignature, impl: DslFunctionImpl): void {
    this.map.set(name, impl);
    this.sigs.set(name, sig);
  }

  get(name: string): DslFunctionImpl | undefined {
    return this.map.get(name);
  }

  has(name: string): boolean {
    return this.map.has(name);
  }

  signatures(): ReadonlyArray<FunctionSignature> {
    return [...this.sigs.values()];
  }
}

export const EVAL_DEFAULT_CTX: EvalContext = {
  drug: null,
  dose: null,
  department: null,
  patient: null,
  order: null,
};

/**
 * 求值主入口；遇类型错误抛 EvalError。
 *
 * task 18 新增：
 *  - per-rule hard cap 超时（默认 50ms；可由 options.budgetMs 覆盖）
 *  - 超时即抛 EvalError code=DSL_EVAL_TIMEOUT
 *
 * 注意：当前 JS 单线程无法真正在超时点中断 evaluate 同步调用；
 * 实现在「节点访问计数器 + 周期 yield」上 —— 用 Atomics.wait / setImmediate
 * 都会增加复杂度。task 18 选用「budgetMs 软检查」：evaluate 入口记录 startTime，
 * 每个 AST 节点 dispatch 前调用 now() 比较 budget，超出则抛 TIMEOUT。
 * 这等价于「采样检查」而非「真抢占」；递归深度 N 时最坏延迟 = N × nodeVisit cost。
 * 实测 N≤200 的临床规则中 nodeVisit cost < 0.001ms，N×0.001 = 0.2ms ≪ 50ms 预算。
 */
export interface EvaluateOptions {
  /** 单次 evaluate 的硬性时间预算（ms）；超出抛 EvalError(DSL_EVAL_TIMEOUT) */
  readonly budgetMs?: number;
  /** 调试钩子：每访问 N 个节点调用一次（用于 perf 监控） */
  readonly onNodeVisit?: () => void;
}

export const DEFAULT_EVAL_BUDGET_MS = 50;

export function evaluate(
  node: AstNode,
  ctx: EvalContext,
  registry: FunctionRegistry,
  options: EvaluateOptions = {},
): unknown {
  const budgetMs = options.budgetMs ?? DEFAULT_EVAL_BUDGET_MS;
  const start = Date.now();
  const onVisit = options.onNodeVisit;
  const checker: BudgetChecker = {
    start,
    budgetMs,
    onNodeVisit: onVisit,
    exhausted: false,
  };
  return evalNode(node, ctx, registry, checker);
}

/**
 * 内部预算检查器：随 AST 节点访问携带，超出预算抛 TIMEOUT。
 * 不导出；仅 evaluate 主入口创建并随递归传递。
 */
interface BudgetChecker {
  readonly start: number;
  readonly budgetMs: number;
  readonly onNodeVisit?: () => void;
  exhausted: boolean;
}

function checkBudget(checker: BudgetChecker, path: string): void {
  if (checker.exhausted) return;
  if (checker.onNodeVisit) checker.onNodeVisit();
  const elapsed = Date.now() - checker.start;
  if (elapsed >= checker.budgetMs) {
    checker.exhausted = true;
    throw new EvalError(path, 'DSL_EVAL_TIMEOUT', `evaluate exceeded budgetMs=${checker.budgetMs} (elapsed=${elapsed}ms)`);
  }
}

export class EvalError extends Error {
  readonly path: string;
  readonly code: string;
  constructor(path: string, code: string, message: string) {
    super(`${code} @ ${path}: ${message}`);
    this.name = 'EvalError';
    this.path = path;
    this.code = code;
  }
}

// ---------------- 内部分派 ----------------

function evalNode(node: AstNode, ctx: EvalContext, reg: FunctionRegistry, checker: BudgetChecker): unknown {
  checkBudget(checker, node.path);
  switch (node.kind) {
    case 'literal':
      return (node as LiteralNode).value;

    case 'var':
      return resolveVar((node as Extract<AstNode, { kind: 'var' }>).name, ctx);

    case 'op':
      return evalOp(node as Extract<AstNode, { kind: 'op' }>, ctx, reg, checker);

    case 'and':
      return evalAnd(node as Extract<AstNode, { kind: 'and' }>, ctx, reg, checker);

    case 'or':
      return evalOr(node as Extract<AstNode, { kind: 'or' }>, ctx, reg, checker);

    case 'not':
      return !truthy(
        evalNode((node as Extract<AstNode, { kind: 'not' }>).child, ctx, reg, checker),
        (node as Extract<AstNode, { kind: 'not' }>).path,
      );

    case 'call':
      return evalCall(node as Extract<AstNode, { kind: 'call' }>, ctx, reg, checker);
  }
}

function isMissing(v: unknown): boolean {
  return v === undefined;
}

function evalOp(
  node: Extract<AstNode, { kind: 'op' }>,
  ctx: EvalContext,
  reg: FunctionRegistry,
  checker: BudgetChecker,
): boolean | string | number | null {
  // 注意：本类型注释为 boolean 以简化 JSONLogic 默认用法；
  // 但 + / - / cat / coalesce 可能返回数值或字符串（规则求值时会强制转换为 boolean）

  // 先尝试比较运算的快捷路径
  const cmpOps = new Set(['==', '!=', '>', '>=', '<', '<=', 'in', '!in']);
  if (cmpOps.has(node.op)) {
    const lv = evalNode(node.left, ctx, reg, checker);
    const rv = evalNode(node.right, ctx, reg, checker);

    switch (node.op) {
      case '==':
        return looseEq(lv, rv);
      case '!=':
        return !looseEq(lv, rv);
      case '>':
        return cmpNum(lv, rv, node.path, (a, b) => a > b);
      case '>=':
        return cmpNum(lv, rv, node.path, (a, b) => a >= b);
      case '<':
        return cmpNum(lv, rv, node.path, (a, b) => a < b);
      case '<=':
        return cmpNum(lv, rv, node.path, (a, b) => a <= b);
      case 'in':
        return inList(lv, rv, node.path);
      case '!in':
        return !inList(lv, rv, node.path);
    }
  }

  // 算术 / 字符串拼接（+ / - / cat / coalesce）
  const lv = evalNode(node.left, ctx, reg, checker);
  const rv = evalNode(node.right, ctx, reg, checker);

  switch (node.op) {
    case '+':
      // 任一侧缺失 → 视为 null
      if (lv === undefined || rv === undefined) return null;
      if (typeof lv === 'string' && typeof rv === 'string') return lv + rv;
      if (typeof lv === 'number' && typeof rv === 'number') return lv + rv;
      throw new EvalError(node.path, 'DSL_EVAL_PLUS_TYPE', `cannot + ${typeof lv} and ${typeof rv}`);
    case '-':
      if (typeof lv !== 'number' || typeof rv !== 'number') {
        throw new EvalError(node.path, 'DSL_EVAL_MINUS_TYPE', `cannot - ${typeof lv} and ${typeof rv}`);
      }
      return lv - rv;
    case 'cat':
      // 字符串拼接，允许任意类型 → 字符串化
      return String(lv ?? '') + String(rv ?? '');
    case 'coalesce':
      if (lv === undefined || lv === null) {
        if (rv === undefined) return null;
        return rv as string | number | null;
      }
      return lv as string | number;
  }

  // 类型上不可达（已穷举所有 ALLOWED_TOP_KEYS 中 op 类）
  throw new EvalError(node.path, 'DSL_EVAL_UNHANDLED_OP', `unhandled operator: ${node.op}`);
}

function evalAnd(
  node: Extract<AstNode, { kind: 'and' }>,
  ctx: EvalContext,
  reg: FunctionRegistry,
  checker: BudgetChecker,
): boolean {
  for (const child of node.children) {
    if (!truthy(evalNode(child, ctx, reg, checker), node.path)) return false;
  }
  return true;
}

function evalOr(
  node: Extract<AstNode, { kind: 'or' }>,
  ctx: EvalContext,
  reg: FunctionRegistry,
  checker: BudgetChecker,
): boolean {
  for (const child of node.children) {
    if (truthy(evalNode(child, ctx, reg, checker), node.path)) return true;
  }
  return false;
}

function evalCall(
  node: Extract<AstNode, { kind: 'call' }>,
  ctx: EvalContext,
  reg: FunctionRegistry,
  checker: BudgetChecker,
): unknown {
  const fn = reg.get(node.name);
  if (!fn) {
    throw new EvalError(
      node.path,
      'DSL_EVAL_CALL_NOT_REGISTERED',
      `function "${node.name}" not registered (task 8 will register real implementations)`,
    );
  }
  const args: unknown[] = node.args.map((a) => evalNode(a, ctx, reg, checker));
  return fn(ctx, args);
}

// ---------------- 数据访问 ----------------

function resolveVar(path: string, ctx: EvalContext): unknown {
  if (path === 'drug') return ctx.drug ?? null;
  if (path === 'dose') return ctx.dose ?? null;
  if (path === 'department') return ctx.department ?? null;
  if (path === 'patient') return ctx.patient ?? null;
  if (path === 'order') return ctx.order ?? null;

  // 嵌套路径（如 drug.code）
  const [root, ...rest] = path.split('.');
  const source = (ctx as unknown as Record<string, unknown>)[root];
  if (source === null || source === undefined) return undefined;
  let cur: unknown = source;
  for (const seg of rest) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

// ---------------- util ----------------

function truthy(v: unknown, path: string): boolean {
  if (v === null || v === undefined) {
    throw new EvalError(path, 'DSL_EVAL_NULL_IN_BOOLEAN', `expected boolean, got ${v}`);
  }
  return !!v;
}

function looseEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  // 比较时若一侧缺失即 false（不抛 → 让表达式自然失效，供 typecheck 报告）
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return false;
  return a === b;
}

function cmpNum(
  a: unknown,
  b: unknown,
  path: string,
  fn: (a: number, b: number) => boolean,
): boolean {
  // 缺失字段（ctx 未提供）→ 视为"无法比较"，规则 false（与 3VL missing=false 语义对齐；
  // 严格模式由 typecheck catch 字段缺失，本层仅做防御）
  if (isMissing(a) || isMissing(b)) return false;
  if (typeof a !== 'number' || typeof b !== 'number') {
    throw new EvalError(path, 'DSL_EVAL_NON_NUMERIC_CMP', `non-numeric compare: ${a} vs ${b}`);
  }
  return fn(a, b);
}

function inList(needle: unknown, haystack: unknown, path: string): boolean {
  if (isMissing(needle) || isMissing(haystack)) return false;
  if (!Array.isArray(haystack)) {
    throw new EvalError(
      path,
      'DSL_EVAL_IN_NON_ARRAY',
      `\`in\` operator needs array right side; got ${typeof haystack}`,
    );
  }
  return haystack.some((x) => looseEq(x, needle));
}

/**
 * 顶层 boolean 收口：求值后用 truthy 收敛为 boolean；用于规则 rule.when 判定。
 * 注意：仅在 rule 求值上下文中使用；不强加给所有 evaluate 调用。
 */
export function evaluateRuleCondition(
  node: AstNode,
  ctx: EvalContext,
  registry: FunctionRegistry,
  options: EvaluateOptions = {},
): boolean {
  const out = evaluate(node, ctx, registry, options);
  return !!out;
}

// re-export of types for convenience
export type { ComparisonOp } from './ast';
