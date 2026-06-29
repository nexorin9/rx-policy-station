/**
 * rx-policy-station · shared · DSL 白名单函数
 * is_pregnant() → boolean
 *
 * 判定当前患者是否处于妊娠状态。
 * ctx.patient.pregnancy: boolean
 *
 * 行为契约：
 *   - ctx 缺失 patient 或 pregnancy 未声明 → false
 *   - 任何非真值（null/undefined/false）→ false
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const is_pregnant_sig = {
  name: 'is_pregnant',
  params: [],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定患者是否处于妊娠状态',
};

export const is_pregnant: DslFunctionImpl = (_ctx, _args: unknown[]): boolean => {
  const patient = _ctx.patient as { pregnancy?: unknown } | null | undefined;
  const flag = patient?.pregnancy;
  return flag === true;
};
