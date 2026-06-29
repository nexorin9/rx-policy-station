/**
 * rx-policy-station · shared · DSL 白名单函数
 * within_department(department_code: string) → boolean
 *
 * 判定当前医嘱所属科室是否等于指定科室编码。
 * ctx.department.code: string（来自 spec.md §3 数据契约）
 *
 * 行为契约：
 *   - ctx 缺失 department → false
 *   - 严格字符串相等
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const within_department_sig = {
  name: 'within_department',
  params: [{ name: 'department_code', type: 'string' as const, required: true }],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定当前医嘱所属科室编码是否匹配',
};

export const within_department: DslFunctionImpl = (_ctx, args: unknown[]): boolean => {
  const code = args[0];
  if (typeof code !== 'string' || code.length === 0) {
    throw new Error('within_department: department_code must be a non-empty string');
  }
  const dept = _ctx.department as { code?: unknown } | null | undefined;
  return dept?.code === code;
};
