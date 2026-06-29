/**
 * rx-policy-station · shared · DSL 白名单函数
 * is_liver_compromised() → boolean
 *
 * 判定当前患者是否处于肝功能不全状态（Child-Pugh B/C 期）。
 * ctx.patient.hepatic_function: 'A' | 'B' | 'C'（Child-Pugh 分级）
 *
 * 行为契约：
 *   - 'B' 或 'C' → true（已受损 / 重度受损）
 *   - 'A'       → false（正常）
 *   - 缺失或非 A/B/C → false（信息不全视为无问题）
 *   - 不依赖外部 KB；与 spec.md §3 patient_attr.hepatic_function 枚举对齐
 *
 * 备注：spec.md §3 patient_attr.json 中 hepatic_function 的合法值仅限 'A' | 'B' | 'C'。
 *       任何大小写混用、非标准值（如 'B级'）一律视为 false。
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const is_liver_compromised_sig = {
  name: 'is_liver_compromised',
  params: [],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定患者是否肝功能不全（Child-Pugh B/C 期）',
};

export const is_liver_compromised: DslFunctionImpl = (_ctx, _args: unknown[]): boolean => {
  const patient = _ctx.patient as { hepatic_function?: unknown } | null | undefined;
  const flag = patient?.hepatic_function;
  // Child-Pugh B 或 C 视为肝功不全（已受损或重度受损）
  return flag === 'B' || flag === 'C';
};
