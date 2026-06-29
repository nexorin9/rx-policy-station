/**
 * rx-policy-station · shared · DSL 白名单函数注册表
 *
 * 把所有白名单函数的「签名 + 实现」聚合到一个 registry：
 *   - registerAll(): 返回同时含有 typecheck 签名表与 evaluate 实现的 FunctionRegistry
 *   - signatures: 与 typecheck.ts 的 DEFAULT_FUNCTIONS 必须保持完全一致；
 *                 任何新增函数必须同步两处。
 *
 * 任务 8 涵盖的 6 个函数：has_allergy / in_history / is_pregnant / within_department /
 *                       within_age_range / creatinine_clearance
 * 任务 19 扩展 4 个函数：is_liver_compromised / within_trimester /
 *                       is_restricted_drug / dose_within_period
 *
 * 全部 10 个白名单函数（与 expr.json / function_whitelist.json 完全一致）。
 */

import { BuiltinFunctionRegistry, type FunctionRegistry } from '../parser/evaluate';
import type { FunctionSignature } from '../parser/ast';

import { has_allergy, has_allergy_sig } from './has_allergy';
import { in_history, in_history_sig } from './in_history';
import { is_pregnant, is_pregnant_sig } from './is_pregnant';
import { within_department, within_department_sig } from './within_department';
import { within_age_range, within_age_range_sig } from './within_age_range';
import {
  creatinine_clearance,
  creatinine_clearance_sig,
} from './creatinine_clearance';
import { is_liver_compromised, is_liver_compromised_sig } from './is_liver_compromised';
import { within_trimester, within_trimester_sig } from './within_trimester';
import { is_restricted_drug, is_restricted_drug_sig } from './is_restricted_drug';
import { dose_within_period, dose_within_period_sig } from './dose_within_period';

/**
 * 任务 8 阶段已实现的 6 个白名单函数签名（含元数据）
 * 任何修改必须同步 typecheck.ts 的 DEFAULT_FUNCTIONS
 */
export const TASK8_FUNCTION_SIGNATURES: ReadonlyArray<FunctionSignature> = [
  has_allergy_sig,
  in_history_sig,
  is_pregnant_sig,
  within_department_sig,
  within_age_range_sig,
  creatinine_clearance_sig,
];

/**
 * 任务 19 阶段新增的 4 个白名单函数签名（含元数据）
 * 任何修改必须同步 typecheck.ts 的 DEFAULT_FUNCTIONS
 */
export const TASK19_FUNCTION_SIGNATURES: ReadonlyArray<FunctionSignature> = [
  is_liver_compromised_sig,
  within_trimester_sig,
  is_restricted_drug_sig,
  dose_within_period_sig,
];

/**
 * 全部 10 个白名单函数签名（task 8 + task 19）
 */
export const ALL_FUNCTION_SIGNATURES: ReadonlyArray<FunctionSignature> = [
  ...TASK8_FUNCTION_SIGNATURES,
  ...TASK19_FUNCTION_SIGNATURES,
];

/**
 * 注册白名单函数到指定 registry（接受外部注入便于测试覆盖）。
 * 任务 8 的 6 函数 + 任务 19 的 4 函数 = 10 个函数全部就绪。
 */
export function registerBuiltinFunctions(reg: BuiltinFunctionRegistry): void {
  // task 8
  reg.register(has_allergy_sig.name, has_allergy_sig, has_allergy);
  reg.register(in_history_sig.name, in_history_sig, in_history);
  reg.register(is_pregnant_sig.name, is_pregnant_sig, is_pregnant);
  reg.register(within_department_sig.name, within_department_sig, within_department);
  reg.register(within_age_range_sig.name, within_age_range_sig, within_age_range);
  reg.register(creatinine_clearance_sig.name, creatinine_clearance_sig, creatinine_clearance);
  // task 19
  reg.register(is_liver_compromised_sig.name, is_liver_compromised_sig, is_liver_compromised);
  reg.register(within_trimester_sig.name, within_trimester_sig, within_trimester);
  reg.register(is_restricted_drug_sig.name, is_restricted_drug_sig, is_restricted_drug);
  reg.register(dose_within_period_sig.name, dose_within_period_sig, dose_within_period);
}

/**
 * 一站式工厂：构造一个已注册所有内置函数的 registry。
 * 用法：
 *   const reg = createBuiltinRegistry();
 *   evaluate(ast, ctx, reg);
 */
export function createBuiltinRegistry(): FunctionRegistry {
  const reg = new BuiltinFunctionRegistry();
  registerBuiltinFunctions(reg);
  return reg;
}
