/**
 * rx-policy-station · shared · DSL 白名单函数
 * within_age_range(lo: number, hi: number) → boolean
 *
 * 判定患者年龄是否在 [lo, hi] 闭区间内（lo ≤ age ≤ hi）。
 * ctx.patient.age: number（单位：岁；新生儿 0 表示 < 1 岁）
 *
 * 行为契约：
 *   - lo > hi 视为参数非法 → false（区间无意义）
 *   - 缺失 age → false
 *   - 任一参数非 number → 抛错
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const within_age_range_sig = {
  name: 'within_age_range',
  params: [
    { name: 'lo', type: 'number' as const, required: true },
    { name: 'hi', type: 'number' as const, required: true },
  ],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定患者年龄是否在 [lo, hi] 闭区间内',
};

export const within_age_range: DslFunctionImpl = (_ctx, args: unknown[]): boolean => {
  const lo = args[0];
  const hi = args[1];
  if (typeof lo !== 'number' || typeof hi !== 'number') {
    throw new Error('within_age_range: lo and hi must be numbers');
  }
  if (lo > hi) return false;
  const patient = _ctx.patient as { age?: unknown } | null | undefined;
  const age = patient?.age;
  if (typeof age !== 'number') return false;
  return age >= lo && age <= hi;
};
