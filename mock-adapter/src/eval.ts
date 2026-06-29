/**
 * rx-policy-station · mock-adapter · eval
 *
 * 在 mock-adapter 进程内对单条 rule 进行本地求值。
 * mock-adapter 没有数据库连接，因此采用"启动时拉 + 30s 轮询"的本地缓存策略；
 * 评估时复用 shared/dsl 的 parse + typecheck + evaluate 路径。
 */

import {
  parseExprSafe,
  typecheck,
  evaluate,
  BuiltinFunctionRegistry,
  DEFAULT_TYPE_CHECK_CTX,
  EVAL_DEFAULT_CTX,
  createBuiltinRegistry,
  registerBuiltinFunctions,
  type EvalContext,
} from '@rxps/shared';

export interface EvalCandidate {
  rule_id: string;
  rule_name: string;
  category: string;
  severity: 'block' | 'warn' | 'info' | 'pass';
  target_codes: string[];
  target_departments: string[];
  version_hash: string;
  content_address: string;
  body: Record<string, unknown>;
}

export interface EvalResult {
  rule_id: string;
  version_hash: string;
  severity: 'block' | 'warn' | 'info' | 'pass';
  hit: boolean;
  reason?: string;
  elapsed_ms: number;
}

/** 共享函数注册表（mock-adapter 端独立创建，保留架构对称性） */
export function createAdapterRegistry(): BuiltinFunctionRegistry {
  const reg = createBuiltinRegistry();
  return reg as BuiltinFunctionRegistry;
}

/** 把 PrescriptionOrder 转成 EvalContext（spec.md §3 数据契约对齐） */
export function buildEvalContext(order: {
  drug_code: string;
  dose_value?: number;
  dose_unit?: string;
  department_code: string;
  patient?: EvalContext['patient'];
  route?: string;
  frequency_per_day?: number;
}): EvalContext {
  return {
    ...EVAL_DEFAULT_CTX,
    drug: { code: order.drug_code },
    dose:
      order.dose_value !== undefined
        ? { value: order.dose_value, unit: order.dose_unit ?? 'mg' }
        : null,
    department: { code: order.department_code },
    patient: order.patient ?? {},
    order: {
      route: order.route,
      frequency_per_day: order.frequency_per_day,
    },
  };
}

/** 求值单条规则 */
export function evalRule(
  candidate: EvalCandidate,
  ctx: EvalContext,
  registry: BuiltinFunctionRegistry,
): EvalResult {
  const t0 = Date.now();
  const body = candidate.body ?? {};
  const expr = (body as any).when ?? (body as any).expression ?? (body as any).expr;

  // 没有 when 表达式 → 视为「always hit」（规则声明本身就是告警）
  if (!expr) {
    return {
      rule_id: candidate.rule_id,
      version_hash: candidate.version_hash,
      severity: candidate.severity,
      hit: true,
      reason: 'rule body without .when expression; always fires',
      elapsed_ms: Date.now() - t0,
    };
  }

  const parsed = parseExprSafe(expr);
  if (!parsed.ok) {
    return {
      rule_id: candidate.rule_id,
      version_hash: candidate.version_hash,
      severity: candidate.severity,
      hit: false,
      reason: `parse error: ${parsed.errors.map((e) => e.message).join('; ')}`,
      elapsed_ms: Date.now() - t0,
    };
  }
  const typeErrors = typecheck(parsed.value, DEFAULT_TYPE_CHECK_CTX);
  if (typeErrors.length > 0) {
    return {
      rule_id: candidate.rule_id,
      version_hash: candidate.version_hash,
      severity: candidate.severity,
      hit: false,
      reason: `typecheck errors: ${typeErrors.length}`,
      elapsed_ms: Date.now() - t0,
    };
  }

  let hit: boolean;
  try {
    const v = evaluate(parsed.value, ctx, registry);
    hit = !!v;
  } catch (e) {
    return {
      rule_id: candidate.rule_id,
      version_hash: candidate.version_hash,
      severity: candidate.severity,
      hit: false,
      reason: `eval error: ${(e as Error).message}`,
      elapsed_ms: Date.now() - t0,
    };
  }

  const messageTemplate = (body as any).then?.message_template ?? (body as any).message;
  return {
    rule_id: candidate.rule_id,
    version_hash: candidate.version_hash,
    severity: candidate.severity,
    hit,
    reason: hit && messageTemplate ? String(messageTemplate) : undefined,
    elapsed_ms: Date.now() - t0,
  };
}

/** 注册白名单函数（task 8/19 的真实实现 + 占位） */
export function registerDefaultBuiltinFunctions(reg: BuiltinFunctionRegistry): void {
  // 调用 shared/src/dsl/functions 注册表统一接口
  registerBuiltinFunctions(reg as any);
  void BuiltinFunctionRegistry;
}