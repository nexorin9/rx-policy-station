/**
 * rx-policy-station · shared · DSL 结构化错误码（task 17）
 *
 * 单一事实来源：
 *   - 所有 typecheck/unify/parse 阶段抛出的错误码常量集中在此
 *   - 文档中按字母排序列出，调用方按 `code` 字符串匹配
 *
 * 错误码规范：
 *   - 格式：DSL_<STAGE>_<KIND>，全大写、下划线分隔
 *   - <STAGE> ∈ {PARSE, TYPE, CALL, UNIFY, CYCLE, ARITH, VAR, FUNC, DRUG, KB}
 *   - 静态期：PARSE / TYPE / CALL / UNIFY / CYCLE / ARITH / VAR / FUNC / DRUG / KB
 *   - 运行时：EVAL_*（与 task 7 evaluate.ts 兼容）
 *
 * 配套：
 *   - 任何错误均承载 path（JSON pointer 风格）+ code + message
 *   - 与 task 7 既有 parse 错误（DSL_PARSE_*）保持向后兼容
 *   - 与 task 7 既有 typecheck 错误（DSL_TYPE_* / DSL_CALL_* / DSL_UNKNOWN_* / DSL_LOGICAL_*）保持向后兼容
 */

export const DSL_ERROR_CODES = {
  // ---- 解析阶段（task 7 既有） ----
  DSL_PARSE_EMPTY_OBJECT: 'DSL_PARSE_EMPTY_OBJECT',
  DSL_PARSE_MULTI_KEY: 'DSL_PARSE_MULTI_KEY',
  DSL_PARSE_UNKNOWN_OPERATOR: 'DSL_PARSE_UNKNOWN_OPERATOR',
  DSL_PARSE_CALL_NOT_WHITELISTED: 'DSL_PARSE_CALL_NOT_WHITELISTED',
  DSL_PARSE_OP_NOT_ARRAY: 'DSL_PARSE_OP_NOT_ARRAY',
  DSL_PARSE_LOGICAL_NOT_ARRAY: 'DSL_PARSE_LOGICAL_NOT_ARRAY',
  DSL_PARSE_LOGICAL_EMPTY: 'DSL_PARSE_LOGICAL_EMPTY',

  // ---- 类型检查阶段（task 7 既有） ----
  DSL_TYPE_MISMATCH: 'DSL_TYPE_MISMATCH',
  DSL_LOGICAL_NON_BOOLEAN: 'DSL_LOGICAL_NON_BOOLEAN',
  DSL_NOT_NON_BOOLEAN: 'DSL_NOT_NON_BOOLEAN',
  DSL_CALL_ARGS_MISSING: 'DSL_CALL_ARGS_MISSING',
  DSL_CALL_ARGS_TOO_MANY: 'DSL_CALL_ARGS_TOO_MANY',
  DSL_CALL_ARG_TYPE: 'DSL_CALL_ARG_TYPE',
  DSL_UNKNOWN_VARIABLE: 'DSL_UNKNOWN_VARIABLE',
  DSL_UNKNOWN_FUNCTION: 'DSL_UNKNOWN_FUNCTION',

  // ---- task 17 新增：unify / 深度类型 ----
  /** 算术 / 字符串拼接操作中一侧为 null/undefined */
  DSL_NULL_IN_ARITH: 'DSL_NULL_IN_ARITH',
  /** 剂量单位混入（mg vs ml）：两侧单位不兼容 */
  DSL_DOSE_UNIT_MISMATCH: 'DSL_DOSE_UNIT_MISMATCH',
  /** 编码缺失：drug_code 引用未在字典声明 */
  DSL_UNKNOWN_DRUG: 'DSL_UNKNOWN_DRUG',
  /** 知识库版本不匹配：规则要求 vX.Y.Z，实际 ctx/version 不一致 */
  DSL_KB_VERSION_MISMATCH: 'DSL_KB_VERSION_MISMATCH',
  /** 循环引用：变量在自身表达式内重复引用（结构循环） */
  DSL_CYCLE_REF: 'DSL_CYCLE_REF',
  /** 函数越权：调用了非白名单函数（与 parse 阶段拒绝等价；typecheck 阶段冗余防御） */
  DSL_FUNC_UNAUTHORIZED: 'DSL_FUNC_UNAUTHORIZED',
  /** unify 阶段无法推导出确定类型（两侧约束冲突） */
  DSL_UNIFY_FAILURE: 'DSL_UNIFY_FAILURE',
} as const;

export type DslErrorCode = (typeof DSL_ERROR_CODES)[keyof typeof DSL_ERROR_CODES];

/** 阶段分组：便于按阶段路由 / 聚合 */
export const DSL_ERROR_STAGE = {
  PARSE: 'parse',
  TYPECHECK: 'typecheck',
  UNIFY: 'unify',
  EVAL: 'evaluate',
} as const;

export type DslErrorStage = (typeof DSL_ERROR_STAGE)[keyof typeof DSL_ERROR_STAGE];

/** 错误严重级别：error 阻断 / warning 仅提示 */
export type DslErrorSeverity = 'error' | 'warning';

/** 通用结构化错误（与 task 7 既有 TypeError / ParseError 兼容） */
export interface DslStructuredError {
  readonly stage: DslErrorStage;
  readonly code: DslErrorCode;
  readonly path: string;
  readonly message: string;
  readonly severity?: DslErrorSeverity;
  readonly actual?: string;
  readonly expected?: string;
}

/** 推断错误严重级别（默认 error；可单独覆盖） */
export function severityOf(code: DslErrorCode): DslErrorSeverity {
  // 现阶段所有错误都是 error；warning 留给 task 21+ 增量引入
  return 'error';
}
