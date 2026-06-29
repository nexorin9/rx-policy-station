/**
 * rx-policy-station · shared (主入口)
 * 各 Phase 任务在此追加：DSL schema、parser、typecheck、evaluate、canonicalize、function registry
 */
export const RXPS_VERSION = '0.1.0';
export const SERVICE_NAME = 'rx-policy-station';

export interface RuleSeverity {
  level: 'pass' | 'info' | 'warn' | 'block';
}

export interface RuleCategory {
  category:
    | 'antimicrobial_stewardship'
    | 'solvent'
    | 'dose_limit'
    | 'special_population'
    | 'insurance_restriction';
}

// 内容寻址 / 规范化
export {
  canonicalize,
  canonicalizeToString,
  contentAddress,
  sha256Hex,
} from './dsl/canonicalize';

// JSON Schema 校验器（task 6）
export {
  validateRule,
  validateDrug,
  validateDose,
  validateDepartment,
  validatePatient,
  validateExpression,
  validateFunctionWhitelist,
  resetValidatorCache,
  SCHEMA_IDS,
} from './dsl/validator';
export type { ValidationError, ValidationResult } from './dsl/validator';

// DSL AST / parser / typecheck / evaluate（task 7）
export type {
  AstNode,
  AstNodeKind,
  AstVisitor,
  LiteralNode,
  VariableNode,
  CallNode,
  OpNode,
  AndNode,
  OrNode,
  NotNode,
  ComparisonOp,
  DslType,
  LiteralValue,
  CtxSchema,
  CtxSource,
  FunctionSignature,
  TypecheckContext,
} from './dsl/parser/ast';
export {
  COMPARISON_OPS,
  WHITELISTED_FUNCTIONS,
  DEFAULT_CTX_SCHEMA,
  VAR_PATH_PREFIX_TO_SOURCE,
  walk,
  literalType,
  describeNode,
} from './dsl/parser/ast';
export {
  parseExpr,
  parseExprSafe,
  ParseFailure,
} from './dsl/parser/parse';
export type { ParseError, ParseResult } from './dsl/parser/parse';
export { typecheck, typecheckBaseOnly, typecheckDeep, DEFAULT_TYPE_CHECK_CTX } from './dsl/parser/typecheck';
export type { TypeError } from './dsl/parser/typecheck';
export { unify, buildUnifyContext } from './dsl/parser/unify';
export type { UnifyError, UnifyContext, InferredType } from './dsl/parser/unify';
export { DSL_ERROR_CODES, DSL_ERROR_STAGE, severityOf } from './dsl/parser/errors';
export type { DslErrorCode, DslErrorStage, DslErrorSeverity, DslStructuredError } from './dsl/parser/errors';
export {
  evaluate,
  evaluateRuleCondition,
  BuiltinFunctionRegistry,
  EVAL_DEFAULT_CTX,
  EvalError,
  DEFAULT_EVAL_BUDGET_MS,
} from './dsl/parser/evaluate';
export type { EvalContext, FunctionRegistry, DslFunctionImpl, EvaluateOptions } from './dsl/parser/evaluate';

// AST 解析缓存（task 18）：复用同一表达式 → AST 的解析结果，避免重复 parse
export {
  AstParseCache,
  defaultParseCache,
  hashExpr,
} from './dsl/parser/cache';
export type { CacheStats, ParseCacheEntry, ParseCacheOptions } from './dsl/parser/cache';

// 白名单函数注册表（task 8）：把签名 + 实现聚合到统一入口
export {
  createBuiltinRegistry,
  registerBuiltinFunctions,
  TASK8_FUNCTION_SIGNATURES,
} from './dsl/functions';
export { has_allergy } from './dsl/functions/has_allergy';
export { in_history } from './dsl/functions/in_history';
export { is_pregnant } from './dsl/functions/is_pregnant';
export { within_department } from './dsl/functions/within_department';
export { within_age_range } from './dsl/functions/within_age_range';
export {
  creatinine_clearance,
  ckdStageFromCrCl,
  CKD_STAGE_THRESHOLDS,
} from './dsl/functions/creatinine_clearance';
