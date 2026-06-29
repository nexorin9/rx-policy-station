/**
 * rx-policy-station · shared · DSL 白名单函数
 * within_trimester(trimester: integer) → boolean
 *
 * 判定当前患者是否处于指定妊娠期。
 * ctx.patient.trimester: 1 | 2 | 3
 * ctx.patient.pregnancy: boolean（前置：必须先处于妊娠状态）
 *
 * 行为契约：
 *   - args[0] 非 1/2/3 → 抛错（参数非法）
 *   - patient.trimester 缺失或不等于指定值 → false
 *   - pregnancy=false 时也返回 false（避免非妊娠患者被错判）
 *
 * 业务场景：孕妇用药安全规则（如 within_trimester(1) → 早孕期禁用 X 药）
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const within_trimester_sig = {
  name: 'within_trimester',
  params: [{ name: 'trimester', type: 'integer' as const, required: true }],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定患者是否处于指定妊娠期（1=早孕期 / 2=中孕期 / 3=晚孕期）',
};

export const within_trimester: DslFunctionImpl = (_ctx, args: unknown[]): boolean => {
  const t = args[0];
  if (t !== 1 && t !== 2 && t !== 3) {
    throw new Error('within_trimester: trimester must be 1, 2 or 3');
  }
  const patient = _ctx.patient as { trimester?: unknown; pregnancy?: unknown } | null | undefined;
  // 前置：必须处于妊娠状态
  if (patient?.pregnancy !== true) return false;
  return patient.trimester === t;
};
