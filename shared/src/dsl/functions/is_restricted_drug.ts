/**
 * rx-policy-station · shared · DSL 白名单函数
 * is_restricted_drug(drug_code: string, payer: string, restriction_type: string) → boolean
 *
 * 判定指定药品是否被医保限用，及限用类型是否匹配。
 *
 * 限制类型（与国家医保局 / 卫健委常用术语对齐）：
 *   - '限级'        — 仅限特定医院级别使用（如「二级以上医院」）
 *   - '限病种'      — 仅限特定适应症使用（如「限退热/镇痛适应症」）
 *   - '限医院级别'  — 仅限特定级别医院使用（如「三级医院」）
 *   - '不限'        — 无医保限用（始终返回 false）
 *
 * 函数行为：
 *   1. 从受限药品注册表（setRestrictedDrugRegistry 注入）查找 drug_code
 *   2. 若 drug 未注册 → false（无信息视为无限制）
 *   3. 若 drug.payer_restriction.type 与 restriction_type 不匹配 → false
 *   4. 若 type 匹配，再检查 payer 上下文：
 *      - 限级 / 限医院级别：检查 payer 是否与 restriction.level 匹配
 *      - 限病种：检查 payer 是否与 restriction.notes 匹配
 *      - 缺省（payer 缺失）→ 仅当 level/notes 缺省时返回 true
 *
 * 真实数据源：
 *   - MVP：使用 setRestrictedDrugRegistry() 注入；默认空
 *   - 生产：从 backend knowledge adapter (winning 知识库) 加载
 *
 * 行为契约：
 *   - args[0..2] 任一缺失或非 string → 抛错
 *   - restriction_type 不在白名单内 → 抛错
 *
 * 与 spec.md §3 数据契约对齐：drug_code / payer / restriction_type
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const RESTRICTION_TYPES = ['限级', '限病种', '限医院级别', '不限'] as const;
export type RestrictionType = (typeof RESTRICTION_TYPES)[number];

/** 限制条目（与 winning.sample.json payer_restriction 对齐） */
export interface RestrictedDrugEntry {
  readonly drug_code: string;
  readonly payer_restriction: {
    readonly type: RestrictionType;
    readonly level?: string | null;
    readonly notes?: string | null;
  };
}

/**
 * 全局受限药品注册表（in-memory）。
 * 生产环境由 backend knowledge adapter 注入；测试环境由 setRestrictedDrugRegistry 注入。
 */
let restrictedDrugRegistry: ReadonlyArray<RestrictedDrugEntry> = [];

/** 注入受限药品注册表（幂等覆盖；用于测试 / 知识库加载） */
export function setRestrictedDrugRegistry(entries: ReadonlyArray<RestrictedDrugEntry>): void {
  restrictedDrugRegistry = entries;
}

/** 清空注册表（测试 teardown 用） */
export function clearRestrictedDrugRegistry(): void {
  restrictedDrugRegistry = [];
}

/** 当前注册表大小（用于调试） */
export function getRestrictedDrugRegistrySize(): number {
  return restrictedDrugRegistry.length;
}

export const is_restricted_drug_sig = {
  name: 'is_restricted_drug',
  params: [
    { name: 'drug_code', type: 'string' as const, required: true },
    { name: 'payer', type: 'string' as const, required: true },
    { name: 'restriction_type', type: 'string' as const, required: true },
  ],
  returns: 'boolean' as const,
  sideEffects: 'read_kb' as const,
  description: '判定指定药品是否被医保限用，且限用类型匹配（限级/限病种/限医院级别）',
};

function isKnownRestrictionType(s: unknown): s is RestrictionType {
  return typeof s === 'string' && (RESTRICTION_TYPES as readonly string[]).includes(s);
}

export const is_restricted_drug: DslFunctionImpl = (_ctx, args: unknown[]): boolean => {
  const drugCode = args[0];
  const payer = args[1];
  const restrictionType = args[2];
  if (typeof drugCode !== 'string' || drugCode.length === 0) {
    throw new Error('is_restricted_drug: drug_code must be a non-empty string');
  }
  if (typeof payer !== 'string' || payer.length === 0) {
    throw new Error('is_restricted_drug: payer must be a non-empty string');
  }
  if (!isKnownRestrictionType(restrictionType)) {
    throw new Error(
      `is_restricted_drug: restriction_type must be one of ${RESTRICTION_TYPES.join('/')}; got ${String(restrictionType)}`,
    );
  }
  if (restrictionType === '不限') {
    return false;
  }
  const entry = restrictedDrugRegistry.find((e) => e.drug_code === drugCode);
  if (!entry) return false;
  if (entry.payer_restriction.type !== restrictionType) return false;
  // 限级 / 限医院级别：payer 与 level 比对
  if (restrictionType === '限级' || restrictionType === '限医院级别') {
    const level = entry.payer_restriction.level;
    if (level === null || level === undefined) return true;
    return level === payer;
  }
  // 限病种：payer 与 notes 比对
  if (restrictionType === '限病种') {
    const notes = entry.payer_restriction.notes;
    if (notes === null || notes === undefined) return true;
    return notes === payer;
  }
  return false;
};
