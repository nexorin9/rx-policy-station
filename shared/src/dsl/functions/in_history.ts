/**
 * rx-policy-station · shared · DSL 白名单函数
 * in_history(history_code: string) → boolean
 *
 * 判定 patient.history[] 是否包含给定 ICD-10 编码。
 * ctx.patient.history: Array<{ code: string, ... }>（来自 spec.md §3 数据契约）
 *
 * 行为契约：
 *   - ctx 缺失 patient 或 history 为空 → false
 *   - 严格字符串相等比较
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const in_history_sig = {
  name: 'in_history',
  params: [{ name: 'history_code', type: 'string' as const, required: true }],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: '判定患者既往史是否包含给定 ICD-10 编码',
};

export const in_history: DslFunctionImpl = (_ctx, args: unknown[]): boolean => {
  const code = args[0];
  if (typeof code !== 'string' || code.length === 0) {
    throw new Error('in_history: history_code must be a non-empty string');
  }
  const patient = _ctx.patient as { history?: unknown } | null | undefined;
  const history = patient?.history;
  if (!Array.isArray(history) || history.length === 0) return false;

  for (const entry of history) {
    if (!entry || typeof entry !== 'object') continue;
    const c = (entry as { code?: unknown }).code;
    if (typeof c === 'string' && c === code) return true;
  }
  return false;
};
