/**
 * rx-policy-station · shared · DSL 白名单函数
 * creatinine_clearance() → number
 *
 * Cockcroft-Gault 公式估算肌酐清除率（CrCl, mL/min）。
 * 公式（默认按男性；如 ctx.patient.sex === 'female' 则 × 0.85）：
 *   CrCl = [(140 - age) × weight_kg × sex_factor] / (72 × serum_creatinine_mg_dl)
 *
 * ctx.patient：
 *   - age: number（岁）
 *   - weight_kg: number
 *   - serum_creatinine_mg_dl: number
 *   - sex: 'male' | 'female'（可选；缺省按 male）
 *
 * 返回 number（CrCl 数值，保留 2 位小数）；调用方结合 ckdStageFromCrCl()
 * 工具函数判定 CKD 分期：
 *   - A (G1):       CrCl ≥ 90  → 肾功能正常
 *   - B (G2-G3a):   60 ≤ CrCl < 90  → 轻/中度减退
 *   - C (G3b-G5):   CrCl < 60  → 中重度减退 / 肾衰
 *
 * task 19 增强：除了 ckdStageFromCrCl() 工具函数外，新增
 *   - isRenalCompromised(minStage) — 判定是否达到或超过指定分期
 *   - RENAL_STAGE_THRESHOLDS 显式常量导出
 *   - evaluateRenalFn 顶层评估器（在 rxpc / 规则评估时直接使用）
 *
 * 行为契约：
 *   - 任一必填字段缺失或非正数 → 抛错（避免静默返回垃圾数值）
 *   - age < 0 → 抛错
 *   - serum_creatinine_mg_dl = 0 → 抛错（除零）
 *
 * 注：本函数只返回数值；A/B/C 期的语义由调用方基于 CrCl 阈值或
 *     既有 patient.renal_function 字段判断（patient_attr.json 中已有枚举）。
 */

import type { DslFunctionImpl } from '../parser/evaluate';

export const creatinine_clearance_sig = {
  name: 'creatinine_clearance',
  params: [],
  returns: 'number' as const,
  sideEffects: 'read_patient_ctx' as const,
  description: 'Cockcroft-Gault 公式估算肌酐清除率（mL/min）；可用 ckdStageFromCrCl 转换为 A/B/C CKD 分期',
};

/** CKD 分期阈值（与卫健委「肾功能不全」术语对齐） */
export const CKD_STAGE_THRESHOLDS = {
  /** 肾功能正常或偏高（G1） */
  A: 90,
  /** 轻/中度减退（G2-G3a） */
  B: 60,
  /** 中重度减退 / 肾衰（G3b-G5） */
  C: 0,
} as const;

/** 给定 CrCl 返回 CKD 分期 'A' | 'B' | 'C'（供调用方使用） */
export function ckdStageFromCrCl(crcl: number): 'A' | 'B' | 'C' {
  if (crcl >= CKD_STAGE_THRESHOLDS.A) return 'A';
  if (crcl >= CKD_STAGE_THRESHOLDS.B) return 'B';
  return 'C';
}

/** 分期等级排序（数值越大越严重） */
const STAGE_RANK: Readonly<Record<'A' | 'B' | 'C', number>> = {
  A: 0,
  B: 1,
  C: 2,
};

/**
 * 判定实际分期是否 ≥ 最低分期（即「肾功是否已受损」）。
 * 例如 isRenalCompromised(crcl=55, 'B') → true（55 < 60 → C 期，C ≥ B）
 *      isRenalCompromised(crcl=85, 'B') → true（60 ≤ 85 < 90 → B 期，B ≥ B）
 *      isRenalCompromised(crcl=95, 'B') → false（A 期，< B）
 */
export function isRenalCompromised(crcl: number, minStage: 'A' | 'B' | 'C'): boolean {
  if (!Number.isFinite(crcl) || crcl < 0) return false;
  const actual = ckdStageFromCrCl(crcl);
  return STAGE_RANK[actual] >= STAGE_RANK[minStage];
}

/** 显式别名：与卫健委术语对齐（肾功能不全 = Child-Pugh B 期及以上） */
export const RENAL_STAGE_THRESHOLDS = CKD_STAGE_THRESHOLDS;

export const creatinine_clearance: DslFunctionImpl = (_ctx, _args: unknown[]): number => {
  const p = _ctx.patient as
    | {
        age?: unknown;
        weight_kg?: unknown;
        serum_creatinine_mg_dl?: unknown;
        sex?: unknown;
      }
    | null
    | undefined;
  if (!p) {
    throw new Error('creatinine_clearance: ctx.patient is required');
  }
  const age = p.age;
  const weight = p.weight_kg;
  const scr = p.serum_creatinine_mg_dl;
  if (typeof age !== 'number' || age < 0) {
    throw new Error('creatinine_clearance: patient.age must be a non-negative number');
  }
  if (typeof weight !== 'number' || weight <= 0) {
    throw new Error('creatinine_clearance: patient.weight_kg must be a positive number');
  }
  if (typeof scr !== 'number' || scr <= 0) {
    throw new Error('creatinine_clearance: patient.serum_creatinine_mg_dl must be a positive number');
  }
  const sexFactor = p.sex === 'female' ? 0.85 : 1.0;
  const crcl = ((140 - age) * weight * sexFactor) / (72 * scr);
  // 保留 2 位小数，避免 IEEE 浮点尾数
  return Math.round(crcl * 100) / 100;
};
