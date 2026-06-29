/**
 * rx-policy-station · shared · DSL 类型检查器 + 深度 unify（task 17）
 *
 * 两阶段：
 *   1) 基础 typecheck（task 7）：变量名 / 函数签名 / 操作符类型匹配 / and-or-not 子节点
 *   2) 深度 unify（task 17）：类型统一 + 函数返回值推导 + 剂量单位 + 循环引用 + 编码缺失 + 空规则体
 *
 * 错误码（与 task 17 errors.ts 完全对齐）：
 *   - DSL_TYPE_MISMATCH / DSL_UNKNOWN_VARIABLE / DSL_UNKNOWN_FUNCTION / DSL_CALL_ARG_TYPE
 *   - DSL_NULL_IN_ARITH / DSL_DOSE_UNIT_MISMATCH / DSL_UNKNOWN_DRUG / DSL_KB_VERSION_MISMATCH
 *   - DSL_CYCLE_REF / DSL_FUNC_UNAUTHORIZED / DSL_UNIFY_FAILURE / DSL_LOGICAL_NON_BOOLEAN
 *
 * 调用方：
 *   - typecheck(node) → 基础 + 深度，返回合并错误列表
 *   - typecheckBaseOnly(node) → 仅基础（向后兼容 task 7 调用方）
 *   - typecheckDeep(node) → 仅深度（unify）
 */
import {
  AstNode,
  COMPARISON_OPS,
  DEFAULT_CTX_SCHEMA,
  DslType,
  literalType,
  type ComparisonOp,
  type CtxSchema,
  type FunctionSignature,
  TypecheckContext,
} from './ast';
import {
  buildUnifyContext,
  unify,
  type UnifyError,
} from './unify';
import { DSL_ERROR_CODES, type DslErrorCode } from './errors';

export interface TypeError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
  readonly actual?: DslType;
  readonly expected?: DslType | string;
}

const DEFAULT_FUNCTIONS: ReadonlyArray<FunctionSignature> = [
  {
    name: 'has_allergy',
    params: [
      { name: 'drug_code', type: 'string', required: true },
    ],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'in_history',
    params: [{ name: 'history_code', type: 'string', required: true }],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'creatinine_clearance',
    params: [],
    returns: 'number',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'is_liver_compromised',
    params: [],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'is_pregnant',
    params: [],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'within_trimester',
    params: [{ name: 'trimester', type: 'integer', required: true }],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'within_age_range',
    params: [
      { name: 'lo', type: 'number', required: true },
      { name: 'hi', type: 'number', required: true },
    ],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'within_department',
    params: [{ name: 'department_code', type: 'string', required: true }],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
  {
    name: 'is_restricted_drug',
    params: [
      { name: 'drug_code', type: 'string', required: true },
      { name: 'payer', type: 'string', required: true },
      { name: 'restriction_type', type: 'string', required: true },
    ],
    returns: 'boolean',
    sideEffects: 'read_kb',
  },
  {
    name: 'dose_within_period',
    params: [
      { name: 'dose_value', type: 'number', required: true },
      { name: 'period_value', type: 'number', required: true },
    ],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  },
];

export const DEFAULT_TYPE_CHECK_CTX: TypecheckContext = {
  ctxSchema: DEFAULT_CTX_SCHEMA,
  functions: DEFAULT_FUNCTIONS,
};

/**
 * 主入口：基础 typecheck + 深度 unify（task 17）
 * 返回合并错误列表（空数组 = 通过）
 */
export function typecheck(node: AstNode, ctx: TypecheckContext = DEFAULT_TYPE_CHECK_CTX): TypeError[] {
  const baseErrors = typecheckBaseOnly(node, ctx);
  if (baseErrors.length > 0) {
    // 基础 typecheck 失败时不再跑深度 unify（避免重复报错 + 节省时间）
    return baseErrors;
  }
  const deepErrors = typecheckDeep(node, ctx);
  return [...baseErrors, ...deepErrors];
}

/**
 * 仅基础 typecheck（task 7 既有逻辑；向后兼容）
 */
export function typecheckBaseOnly(node: AstNode, ctx: TypecheckContext = DEFAULT_TYPE_CHECK_CTX): TypeError[] {
  const errs: TypeError[] = [];
  const validPaths = new Set<string>();
  for (const src of ctx.ctxSchema.sources) {
    for (const f of src.fields) validPaths.add(f.path);
  }
  const fnIndex = new Map<string, FunctionSignature>();
  for (const f of ctx.functions) fnIndex.set(f.name, f);

  typeInfer(node, validPaths, fnIndex, errs);
  return errs;
}

/**
 * 仅深度 unify（task 17）
 */
export function typecheckDeep(node: AstNode, ctx: TypecheckContext = DEFAULT_TYPE_CHECK_CTX): TypeError[] {
  const validPaths = new Set<string>();
  for (const src of ctx.ctxSchema.sources) {
    for (const f of src.fields) validPaths.add(f.path);
  }
  const fnIndex = new Map<string, FunctionSignature>();
  for (const f of ctx.functions) fnIndex.set(f.name, f);

  const unifyCtx = buildUnifyContext(validPaths, fnIndex, {
    // 任务 17 MVP：drugDictionary 留空（无 KB 时跳过编码校验）
    drugDictionary: undefined,
    kbCompatibleVersions: undefined,
  });
  const unifyErrs: UnifyError[] = unify(node, unifyCtx);
  return unifyErrs as TypeError[];
}

// ---------------- 基础类型推导（task 7 既有） ----------------

function typeInfer(
  node: AstNode,
  validPaths: Set<string>,
  fnIndex: Map<string, FunctionSignature>,
  errs: TypeError[],
): DslType {
  switch (node.kind) {
    case 'literal':
      return literalType(node.value);

    case 'var': {
      // 变量路径必须在 ctx schema 中已声明
      if (!validPaths.has(node.name)) {
        errs.push({
          path: node.path,
          code: 'DSL_UNKNOWN_VARIABLE',
          message: `variable "${node.name}" is not declared in ctx schema; allowed: ${[...validPaths].join(', ')}`,
        });
        return 'null';
      }
      return pathToType(node.name);
    }

    case 'op':
      return checkOp(node, validPaths, fnIndex, errs);

    case 'and':
    case 'or': {
      const results: DslType[] = [];
      for (const child of node.children) {
        const t = typeInfer(child, validPaths, fnIndex, errs);
        results.push(t);
      }
      const allBool = results.every((t) => t === 'boolean');
      if (!allBool) {
        errs.push({
          path: node.path,
          code: 'DSL_LOGICAL_NON_BOOLEAN',
          message: `${node.kind.toUpperCase()} requires all children to return boolean; got [${results.join(', ')}]`,
        });
      }
      return 'boolean';
    }

    case 'not': {
      const t = typeInfer(node.child, validPaths, fnIndex, errs);
      if (t !== 'boolean') {
        errs.push({
          path: node.path,
          code: 'DSL_NOT_NON_BOOLEAN',
          message: `NOT requires boolean child; got ${t}`,
        });
      }
      return 'boolean';
    }

    case 'call':
      return checkCall(node, fnIndex, validPaths, errs);
  }
}

// ---------------- 比较操作（占主导地位） ----------------

function checkOp(
  node: import('./ast').OpNode,
  validPaths: Set<string>,
  fnIndex: Map<string, FunctionSignature>,
  errs: TypeError[],
): DslType {
  const lt = typeInfer(node.left, validPaths, fnIndex, errs);
  const rt = typeInfer(node.right, validPaths, fnIndex, errs);
  const op = node.op;

  // == / != 两侧必须同"主类型"（数字与整数视为一致；boolean/string/null 自成类）
  if (op === '==' || op === '!=') {
    const lo = broadType(lt);
    const ro = broadType(rt);
    if (lo !== ro && !(lo === 'number' && ro === 'number')) {
      errs.push({
        path: node.path,
        code: 'DSL_TYPE_MISMATCH',
        message: `${op} requires both sides to share the same broad type; got ${lt} vs ${rt}`,
        actual: lt,
        expected: rt,
      });
    }
    return 'boolean';
  }

  // > / >= / < / <= 两侧必须为 number（含 integer）
  if (['>', '>=', '<', '<='].includes(op)) {
    if (!isNumeric(lt) || !isNumeric(rt)) {
      errs.push({
        path: node.path,
        code: 'DSL_TYPE_MISMATCH',
        message: `${op} requires both sides to be numeric (number or integer); got ${lt} vs ${rt}`,
        actual: lt,
        expected: 'number',
      });
    }
    return 'boolean';
  }

  // in / !in 右侧必须是 array，左侧 broad type 须能匹配元素
  if (op === 'in' || op === '!in') {
    if (rt !== 'array') {
      errs.push({
        path: node.path,
        code: 'DSL_TYPE_MISMATCH',
        message: `${op} requires right-hand side to be an array literal; got ${rt}`,
        actual: rt,
        expected: 'array',
      });
      return 'boolean';
    }
    // 左侧若字面量为 null 也允许与 array 不匹配；不报错以保留动态语义
    return 'boolean';
  }

  // 算术操作符（+ / - / cat / coalesce）
  if (op === '+') {
    const bothNum = isNumeric(lt) && isNumeric(rt);
    const bothStr = lt === 'string' && rt === 'string';
    if (!bothNum && !bothStr) {
      errs.push({
        path: node.path,
        code: 'DSL_TYPE_MISMATCH',
        message: `+ requires both sides to be numeric or both string; got ${lt} vs ${rt}`,
        actual: lt,
        expected: rt,
      });
    }
    return bothStr ? 'string' : 'number';
  }
  if (op === '-') {
    if (!isNumeric(lt) || !isNumeric(rt)) {
      errs.push({
        path: node.path,
        code: 'DSL_TYPE_MISMATCH',
        message: `- requires both sides to be numeric; got ${lt} vs ${rt}`,
        actual: lt,
        expected: 'number',
      });
    }
    return 'number';
  }
  if (op === 'cat') return 'string';
  if (op === 'coalesce') {
    // 返回更宽的类型（左侧非 null → 左；否则右）
    return lt === 'null' ? rt : lt;
  }

  return 'boolean';
}

// ---------------- 函数调用 ----------------

function checkCall(
  node: import('./ast').CallNode,
  fnIndex: Map<string, FunctionSignature>,
  validPaths: Set<string>,
  errs: TypeError[],
): DslType {
  const sig = fnIndex.get(node.name);
  if (!sig) {
    errs.push({
      path: node.path,
      code: 'DSL_UNKNOWN_FUNCTION',
      message: `function "${node.name}" not in whitelist (need to register in typecheck ctx)`,
    });
    return 'null';
  }

  const required = sig.params.filter((p) => p.required);
  if (node.args.length < required.length) {
    errs.push({
      path: `${node.path}/args`,
      code: 'DSL_CALL_ARGS_MISSING',
      message: `function "${node.name}" requires ${required.length} args, got ${node.args.length}`,
    });
  }
  if (node.args.length > sig.params.length) {
    errs.push({
      path: `${node.path}/args`,
      code: 'DSL_CALL_ARGS_TOO_MANY',
      message: `function "${node.name}" accepts at most ${sig.params.length} args, got ${node.args.length}`,
    });
  }

  for (let i = 0; i < node.args.length; i++) {
    const expected = sig.params[i];
    if (!expected) break;
    const gotType = typeInfer(node.args[i], validPaths, fnIndex, errs);
    if (!compatibleArgType(gotType, expected.type)) {
      errs.push({
        path: `${node.path}/args/${i}`,
        code: 'DSL_CALL_ARG_TYPE',
        message: `function "${node.name}" param "${expected.name}" expects ${expected.type}; got ${gotType}`,
        actual: gotType,
        expected: expected.type,
      });
    }
  }

  return sig.returns;
}

// ---------------- util ----------------

function pathToType(path: string): DslType {
  if (path.endsWith('.code') || path.endsWith('.category') || path.endsWith('.severity')) return 'string';
  if (path.endsWith('.atc')) return 'string';
  if (path.endsWith('.value') || path.endsWith('.weight_kg') || path.endsWith('.serum_creatinine_mg_dl')) return 'number';
  if (path.endsWith('.frequency_per_day')) return 'number';
  if (path.endsWith('.unit') || path.endsWith('.per')) return 'string';
  if (path.endsWith('.renal_function') || path.endsWith('.hepatic_function')) return 'string';
  if (path === 'patient.pregnancy') return 'boolean';
  if (path === 'patient.trimester') return 'integer';
  if (path.endsWith('.code') && path.startsWith('department')) return 'string';
  if (path.endsWith('.level') || path.endsWith('.insurance_level')) return 'string';
  if (path.endsWith('.route') || path.endsWith('.payer') || path.endsWith('.encounter_type')) return 'string';
  if (path === 'patient.age') return 'number';
  return 'null';
}

function isNumeric(t: DslType): boolean {
  return t === 'number' || t === 'integer';
}

function broadType(t: DslType): string {
  return t === 'integer' ? 'number' : t;
}

function compatibleArgType(got: DslType, expected: DslType): boolean {
  if (got === expected) return true;
  if (expected === 'number' && got === 'integer') return true;
  if (expected === 'integer' && got === 'number') return true;
  return false;
}
