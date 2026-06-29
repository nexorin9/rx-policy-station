/**
 * rx-policy-station · shared · DSL 白名单函数
 * has_allergy(drug_code: string) → boolean
 *
 * 判定 patient.allergy[] 是否包含给定 drug_code：
 *   - 精确匹配：allergy[i].drug_code === drug_code
 *   - 分类匹配：allergy[i].atc_prefix 与 drug 的 atc 编码前缀匹配
 *     （如 J01C「青霉素类」下任一具体药都算青霉素类过敏）
 *
 * ctx 要求：
 *   - patient.allergy: Array<{ drug_code?, atc_prefix?, reaction? }>（可空）
 *   - drug.atc: string | undefined（atc 分类匹配时用）
 *
 * 行为契约：
 *   - ctx 缺失 patient → false（无过敏信息视为无过敏）
 *   - args[0] 缺失或非 string → 抛 EvalError DSL_CALL_ARG_TYPE
 *   - 任一 allergy 命中 → true；否则 false
 */

import type { DslFunctionImpl, EvalContext } from '../parser/evaluate';

export const has_allergy_sig = {
  name: 'has_allergy',
  params: [{ name: 'drug_code', type: 'string' as const, required: true }],
  returns: 'boolean' as const,
  sideEffects: 'read_patient_ctx' as const,
  description:
    '检测患者是否对指定药品过敏（精确匹配 drug_code 或 ATC 分类前缀匹配）',
};

export const has_allergy: DslFunctionImpl = (ctx: EvalContext, args: unknown[]): boolean => {
  const drugCode = args[0];
  if (typeof drugCode !== 'string' || drugCode.length === 0) {
    throw new Error('has_allergy: drug_code must be a non-empty string');
  }
  const allergyRaw = ctx.patient?.allergy;
  if (!Array.isArray(allergyRaw) || allergyRaw.length === 0) return false;

  const drugAtc = (ctx.drug as { atc?: unknown } | null | undefined)?.atc;
  const drugAtcStr = typeof drugAtc === 'string' ? drugAtc : '';

  for (const entry of allergyRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { drug_code?: unknown; atc_prefix?: unknown };
    // 精确匹配
    if (typeof e.drug_code === 'string' && e.drug_code === drugCode) return true;
    // ATC 分类前缀匹配：allergy.atc_prefix 必须是 drug.atc 的前缀
    if (
      typeof e.atc_prefix === 'string' &&
      e.atc_prefix.length > 0 &&
      drugAtcStr.length >= e.atc_prefix.length &&
      drugAtcStr.startsWith(e.atc_prefix)
    ) {
      return true;
    }
  }
  return false;
};
