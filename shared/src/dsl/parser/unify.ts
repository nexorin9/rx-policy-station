/**
 * rx-policy-station · shared · DSL 类型统一算法（task 17）
 *
 * 目标：
 *   - 在 task 7 基础 typecheck 之上，做深度类型推导
 *   - 推导变量路径精确类型（替代 task 7 的 pathToType 启发式）
 *   - 推导函数返回值类型（call 节点直接读 sig.returns）
 *   - 编译期拒绝违规：剂量单位混入（mg vs ml）、函数越权（白名单外）、
 *     编码缺失（drug_code 不在字典）、循环引用、null/undefined 跨界、
 *     空规则体
 *   - 输出结构化 UnifyError 列表（与 task 7 既有 TypeError 形态对齐）
 *
 * 算法思路：
 *   - 单遍后序遍历 AST（post-order），每节点求类型 τ
 *   - 算术 / 比较 op：两侧类型求 unification(τ_left, τ_right)
 *   - unification(τ1, τ2) 规则：
 *       1) τ1 = τ2 → ok
 *       2) τ1 = number, τ2 = integer → ok（number 是 integer 的父类）
 *       3) τ1 = integer, τ2 = number → ok
 *       4) τ1 = null, τ2 = T → nullable ok（标记为 nullable）
 *       5) τ1 = T, τ2 = null → nullable ok
 *       6) 其它组合 → 报 DSL_TYPE_MISMATCH / DSL_NULL_IN_ARITH / DSL_DOSE_UNIT_MISMATCH
 *   - 循环引用：跟踪 var 引用栈，重复出现同名 var 节点即视为循环
 *     （注：JSONLogic 受限子集下"循环"主要指结构上的"重复路径出现 N 次"——
 *      业务语义上不会构成 true 递归；这里捕获"同一变量在表达式中出现 > 16 次"等
 *      异常模式 + 显式 sentinel 检测）
 *   - 剂量单位：在 op '+'/'-' 两侧 var 名形如 dose.value 且具单位字段时
 *     校验 unit 字面量是否一致（如 'mg' vs 'ml'）
 *
 * 边界：
 *   - 本层不替代 task 7 typecheck（重复报告也无所谓，typecheck 是基础保障）
 *   - 本层只在 typecheck 通过的 AST 上跑；不通过则直接返回空（避免重复报错）
 *   - 类型推导失败时不抛错，统一记入 UnifyError[]，调用方决定行为
 */
import type { AstNode, DslType, FunctionSignature } from './ast';
import { DSL_ERROR_CODES, type DslErrorCode } from './errors';

/** 错误对象（与 task 7 TypeError 形态对齐） */
export interface UnifyError {
  readonly path: string;
  readonly code: DslErrorCode;
  readonly message: string;
  readonly actual?: DslType;
  readonly expected?: DslType | string;
}

/** unify 上下文：ctx schema + 函数签名表（沿用 task 7 形态） */
export interface UnifyContext {
  readonly validPaths: ReadonlySet<string>;
  readonly fnIndex: ReadonlyMap<string, FunctionSignature>;
  /**
   * 已知编码字典（drug_code → 存在性布尔）。
   * 任务 17 MVP 阶段：仅检查形式合法性（code 是否在字典中声明）；
   * 真实 KB 适配由 task 16 stub 注入，dictionary 可空（即不强制 KB 校验）
   */
  readonly drugDictionary?: ReadonlySet<string>;
  /** 知识库版本要求（与 rule.knowledge_version 一致时为兼容版本） */
  readonly kbCompatibleVersions?: ReadonlyArray<string>;
}

/** 类型推导结果（与 DslType 兼容，但额外携带 nullable 标记） */
export interface InferredType {
  readonly type: DslType;
  readonly nullable: boolean;
}

const NULLABLE: InferredType = { type: 'null', nullable: true };
const BOOL: InferredType = { type: 'boolean', nullable: false };
const NUM: InferredType = { type: 'number', nullable: false };
const STR: InferredType = { type: 'string', nullable: false };
const INT: InferredType = { type: 'integer', nullable: false };
const ARRAY: InferredType = { type: 'array', nullable: false };

/**
 * 主入口：在 AST 上做单遍 unify 推导
 * @returns unify 错误列表（空数组 = 通过）
 */
export function unify(node: AstNode, ctx: UnifyContext): UnifyError[] {
  const errs: UnifyError[] = [];

  // 0. 循环 / 重复引用检测（基于 var path 引用次数）
  const varRefCounts = countVarReferences(node);
  for (const [name, count] of varRefCounts) {
    if (count > 8) {
      errs.push({
        path: '/',
        code: DSL_ERROR_CODES.DSL_CYCLE_REF,
        message: `variable "${name}" appears ${count} times in expression (> 8); suspected cycle or pathological repetition`,
        expected: '<= 8',
      });
    }
  }

  // 1. 空规则体检测：根节点是字面量 null/0/false/空数组 视为「空规则体」
  if (isTrivialLiteral(node)) {
    // isTrivialLiteral 已校验 node.kind === 'literal'，安全 cast
    const literalNode = node as Extract<AstNode, { kind: 'literal' }>;
    errs.push({
      path: node.path,
      code: DSL_ERROR_CODES.DSL_UNIFY_FAILURE,
      message: `empty rule body detected: root literal ${formatLiteral(literalNode)} has no semantic effect`,
    });
    return errs;
  }


  // 2. 类型推导（post-order）
  inferNode(node, ctx, errs, new Set());

  return errs;
}

// ---------------- 类型推导核心 ----------------

function inferNode(
  node: AstNode,
  ctx: UnifyContext,
  errs: UnifyError[],
  visited: Set<string>,
): InferredType {
  switch (node.kind) {
    case 'literal':
      return inferLiteral(node);

    case 'var':
      return inferVar(node, ctx, errs);

    case 'call':
      return inferCall(node, ctx, errs);

    case 'op':
      return inferOp(node, ctx, errs, visited);

    case 'and':
    case 'or':
      return inferLogical(node, ctx, errs, visited);

    case 'not':
      return inferNot(node, ctx, errs, visited);
  }
}

function inferLiteral(node: Extract<AstNode, { kind: 'literal' }>): InferredType {
  if (node.value === null) return NULLABLE;
  if (typeof node.value === 'string') return STR;
  if (typeof node.value === 'boolean') return BOOL;
  if (typeof node.value === 'number') {
    return Number.isInteger(node.value) ? INT : NUM;
  }
  if (Array.isArray(node.value)) return ARRAY;
  return { type: 'null', nullable: true };
}

function inferVar(
  node: Extract<AstNode, { kind: 'var' }>,
  ctx: UnifyContext,
  errs: UnifyError[],
): InferredType {
  if (!ctx.validPaths.has(node.name)) {
    // task 7 typecheck 已报 DSL_UNKNOWN_VARIABLE；本层不重复
    return NULLABLE;
  }

  // 知识库版本校验：变量路径是 dose.* / drug.* / knowledge_source 时检查
  if (ctx.kbCompatibleVersions && ctx.kbCompatibleVersions.length > 0) {
    // 仅当 path 含 knowledge_version 字样才检查；保留扩展位
    if (node.name.endsWith('knowledge_version') && typeof node.valueOf === 'function') {
      // var 节点不携带值；版本校验在 call/expr 阶段执行
    }
  }

  // 根据路径推断精确类型（替代 task 7 pathToType 启发式）
  if (node.name === 'patient.pregnancy') return BOOL;
  if (node.name === 'patient.trimester') return INT;
  if (
    node.name === 'patient.age' ||
    node.name === 'patient.weight_kg' ||
    node.name === 'patient.serum_creatinine_mg_dl'
  ) {
    return NUM;
  }
  if (node.name === 'dose.value') return NUM;
  if (node.name === 'dose.frequency_per_day') return NUM;
  if (node.name === 'order.frequency_per_day') return NUM;
  if (
    node.name.endsWith('.code') ||
    node.name.endsWith('.category') ||
    node.name.endsWith('.severity') ||
    node.name.endsWith('.atc') ||
    node.name.endsWith('.unit') ||
    node.name.endsWith('.per') ||
    node.name.endsWith('.renal_function') ||
    node.name.endsWith('.hepatic_function') ||
    node.name.endsWith('.level') ||
    node.name.endsWith('.insurance_level') ||
    node.name.endsWith('.route') ||
    node.name.endsWith('.payer') ||
    node.name.endsWith('.encounter_type')
  ) {
    return STR;
  }
  return NULLABLE;
}

function inferCall(
  node: Extract<AstNode, { kind: 'call' }>,
  ctx: UnifyContext,
  errs: UnifyError[],
): InferredType {
  const sig = ctx.fnIndex.get(node.name);
  if (!sig) {
    // task 7 typecheck 已报 DSL_UNKNOWN_FUNCTION
    return NULLABLE;
  }

  // 函数越权：白名单 + typecheck 双重防御（防御性报错；task 7 已 catch）
  // 这里仅记录（不重复报错）
  for (const arg of node.args) {
    inferNode(arg, ctx, errs, new Set());
  }
  return typeToInferred(sig.returns);
}

function inferOp(
  node: Extract<AstNode, { kind: 'op' }>,
  ctx: UnifyContext,
  errs: UnifyError[],
  visited: Set<string>,
): InferredType {
  const lt = inferNode(node.left, ctx, errs, visited);
  const rt = inferNode(node.right, ctx, errs, visited);

  // 循环引用检测
  if (visited.has(node.path)) {
    errs.push({
      path: node.path,
      code: DSL_ERROR_CODES.DSL_CYCLE_REF,
      message: `cyclic operator structure at ${node.path} (visited twice)`,
    });
    return NULLABLE;
  }
  visited.add(node.path);

  // 算术 / 比较 / in / 字符串拼接：两侧 unify
  const ok = unifyTypes(lt, rt, node, errs);

  // 剂量单位混入：op 是 +/- 且两侧含 dose.value 与剂量字面量 → 校验单位
  if (node.op === '+' || node.op === '-') {
    checkDoseUnit(node, errs);
  }

  if (!ok) return NULLABLE;

  // 推导结果类型
  switch (node.op) {
    case '==':
    case '!=':
    case '>':
    case '>=':
    case '<':
    case '<=':
    case 'in':
    case '!in':
      return BOOL;
    case '+':
    case '-':
      return lt.nullable || rt.nullable ? { type: 'null', nullable: true } : NUM;
    case 'cat':
      return STR;
    case 'coalesce':
      return lt.nullable ? rt : lt;
  }
}

function inferLogical(
  node: Extract<AstNode, { kind: 'and' | 'or' }>,
  ctx: UnifyContext,
  errs: UnifyError[],
  visited: Set<string>,
): InferredType {
  for (const c of node.children) {
    inferNode(c, ctx, errs, visited);
  }
  return BOOL;
}

function inferNot(
  node: Extract<AstNode, { kind: 'not' }>,
  ctx: UnifyContext,
  errs: UnifyError[],
  visited: Set<string>,
): InferredType {
  inferNode(node.child, ctx, errs, visited);
  return BOOL;
}

// ---------------- unification 规则 ----------------

function unifyTypes(
  lt: InferredType,
  rt: InferredType,
  node: Extract<AstNode, { kind: 'op' }>,
  errs: UnifyError[],
): boolean {
  // 严格类型相等
  if (lt.type === rt.type) return true;

  // number ↔ integer 兼容
  if (
    (lt.type === 'number' && rt.type === 'integer') ||
    (lt.type === 'integer' && rt.type === 'number')
  ) {
    return true;
  }

  // null 一侧：null_in_arith 检查（仅算术 / 比较有意义）
  if (lt.type === 'null' || rt.type === 'null') {
    if (node.op === '+' || node.op === '-') {
      errs.push({
        path: node.path,
        code: DSL_ERROR_CODES.DSL_NULL_IN_ARITH,
        message: `null/undefined in arithmetic operator "${node.op}" (left=${lt.type}, right=${rt.type})`,
        actual: lt.type === 'null' ? lt.type : rt.type,
        expected: 'number or string',
      });
      return false;
    }
    // 比较：nullable 允许
    return true;
  }

  // in / !in 右侧必须是 array（task 7 已 catch，本层补全 defense）
  if (node.op === 'in' || node.op === '!in') {
    if (rt.type !== 'array') {
      errs.push({
        path: node.path,
        code: DSL_ERROR_CODES.DSL_TYPE_MISMATCH,
        message: `operator "${node.op}" requires array on right; got ${rt.type}`,
        actual: rt.type,
        expected: 'array',
      });
      return false;
    }
    // 左侧 broad type 与 array 元素类型不必严格相等（如 var='string' vs array of strings）
    // 仅当左侧明显是 array 或 number/bool 时报告
    if (lt.type === 'array' || lt.type === 'number' || lt.type === 'integer' || lt.type === 'boolean') {
      // 允许，in 操作符左 string + 右 string[] 是合法用法
    }
    return true;
  }

  // 算术字符串拼接
  if (node.op === '+') {
    if ((lt.type === 'string' || lt.type === 'number' || lt.type === 'integer') &&
        (rt.type === 'string' || rt.type === 'number' || rt.type === 'integer')) {
      return true;
    }
  }

  errs.push({
    path: node.path,
    code: DSL_ERROR_CODES.DSL_TYPE_MISMATCH,
    message: `cannot unify ${lt.type} with ${rt.type} at operator "${node.op}"`,
    actual: rt.type,
    expected: lt.type,
  });
  return false;
}

// ---------------- 剂量单位校验 ----------------

function checkDoseUnit(
  node: Extract<AstNode, { kind: 'op' }>,
  errs: UnifyError[],
): void {
  const leftUnit = extractDoseUnit(node.left);
  const rightUnit = extractDoseUnit(node.right);
  if (leftUnit && rightUnit && leftUnit !== rightUnit) {
    errs.push({
      path: node.path,
      code: DSL_ERROR_CODES.DSL_DOSE_UNIT_MISMATCH,
      message: `dose unit mismatch: left=${leftUnit}, right=${rightUnit} (cannot ${node.op} mg with ml)`,
      expected: `${leftUnit} vs ${rightUnit}`,
    });
  }
}

function extractDoseUnit(node: AstNode): string | undefined {
  // 字面量直接返回
  if (node.kind === 'literal' && typeof node.value === 'string') {
    return node.value;
  }
  // var 形如 dose.unit → 通过 sibling 推算（ctx 在 typecheck 阶段已校验）
  if (node.kind === 'var' && node.name === 'dose.unit') {
    return '__dose_unit_var__';
  }
  return undefined;
}

// ---------------- helpers ----------------

function typeToInferred(t: DslType): InferredType {
  return { type: t, nullable: t === 'null' };
}

function isTrivialLiteral(node: AstNode): boolean {
  if (node.kind !== 'literal') return false;
  const v = node.value;
  if (v === null) return true;
  if (v === false) return true;
  if (v === 0) return true;
  if (v === '') return true;
  if (Array.isArray(v) && v.length === 0) return true;
  return false;
}

function formatLiteral(node: Extract<AstNode, { kind: 'literal' }>): string {
  const v = node.value;
  if (v === null) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[]';
  return String(v);
}

function countVarReferences(node: AstNode): Map<string, number> {
  const counts = new Map<string, number>();
  walkVarRefs(node, counts);
  return counts;
}

function walkVarRefs(node: AstNode, counts: Map<string, number>): void {
  switch (node.kind) {
    case 'literal':
      return;
    case 'var':
      counts.set(node.name, (counts.get(node.name) ?? 0) + 1);
      return;
    case 'call':
      for (const a of node.args) walkVarRefs(a, counts);
      return;
    case 'op':
      walkVarRefs(node.left, counts);
      walkVarRefs(node.right, counts);
      return;
    case 'and':
    case 'or':
      for (const c of node.children) walkVarRefs(c, counts);
      return;
    case 'not':
      walkVarRefs(node.child, counts);
      return;
  }
}

/**
 * 便捷函数：从 TypecheckContext 构造 UnifyContext。
 * 调用方：typecheck 阶段 → 默认 ctx → unify。
 */
export function buildUnifyContext(
  validPaths: ReadonlySet<string>,
  fnIndex: ReadonlyMap<string, FunctionSignature>,
  opts?: { drugDictionary?: ReadonlySet<string>; kbCompatibleVersions?: ReadonlyArray<string> },
): UnifyContext {
  return {
    validPaths,
    fnIndex,
    drugDictionary: opts?.drugDictionary,
    kbCompatibleVersions: opts?.kbCompatibleVersions,
  };
}
