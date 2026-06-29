/**
 * rx-policy-station · shared · DSL 白名单函数
 * dose_within_period(dose_value: number, period_value: number) → boolean
 *
 * 判定当前医嘱的单次剂量是否在周期允许范围内。
 * 常用于「日剂量上限」「单次剂量上限」「周期内累计上限」等规则。
 *
 * ctx.dose.value: 当前医嘱剂量（数值）
 * ctx.dose.per:   剂量单位周期（dose / day / h / kg / m2）
 *
 * 函数行为：
 *   - 读取 ctx.dose.value 作当前剂量；与 args[0]（dose_value）和 args[1]（period_value）无关
 *   - 若 ctx.dose.value ≤ period_value → true（在范围内）
 *   - 若 ctx.dose.value > period_value → false（超量）
 *   - 若 ctx.dose.value 缺失 → false（无信息视为不在范围）
 *
 * 行为契约：
 *   - args[0]/args[1] 非 number → 抛错（参数非法）
 *   - args[0] < 0 或 args[1] < 0 → 抛错
 *
 * 业务场景：
 *   - 头孢哌酮日剂量 ≤ 9g：dose_within_period(0, 9) → 若 ctx.dose.value=4 则 true
 *   - 阿莫西林儿童单次 ≤ 500mg：dose_within_period(0, 0.5)
 *
 * 备注：本函数签名与 typecheck 的 dose_within_period(dose_value, period_value) 一致；
 *       dose_value 参数预留用于未来扩展（如外部传入阈值），MVP 仅用 period_value。
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const dose_within_period_sig = {
  name: 'dose_within_period',
  params: [
    { name: 'dose_value', type: 'number' as const, required: true },
    { name: 'period_value', type: 'number' as const, required: true },
  ],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定 ctx.dose.value 是否在 period_value 阈值内（≤）；dose_value 预留扩展位',
};

export const dose_within_period: DslFunctionImpl = (ctx, args: unknown[]): boolean => {
  const doseValue = args[0];
  const periodValue = args[1];
  if (typeof doseValue !== 'number' || typeof periodValue !== 'number') {
    throw new Error('dose_within_period: dose_value and period_value must be numbers');
  }
  if (doseValue < 0 || periodValue < 0) {
    throw new Error('dose_within_period: dose_value and period_value must be non-negative');
  }
  const doseRaw = ctx.dose as { value?: unknown } | null | undefined;
  const currentDose = doseRaw?.value;
  if (typeof currentDose !== 'number') return false;
  return currentDose <= periodValue;
};
