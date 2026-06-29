/**
 * rx-policy-station · shared · ajv 校验器
 *
 * 加载 schema/ 下全部 JSON Schema（drug / dose / department / patient_attr / rule / expr / function_whitelist），
 * 对外暴露 validateRule / validateDrug / validatePatient / validateDepartment / validateFunctionWhitelist。
 *
 * - 编译期一次性 addSchema + compile，ajv 实例可复用
 * - 全部错误以结构化形态返回：{ok, errors[]}, errors[i] = {path, message, code}
 * - 与 task 7 parser/typecheck 解耦：本校验器只做 shape 校验，类型推导与函数签名匹配由 typecheck 处理
 */
import Ajv, { ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import drugSchema from './schema/drug.json';
import doseSchema from './schema/dose.json';
import departmentSchema from './schema/department.json';
import patientAttrSchema from './schema/patient_attr.json';
import ruleSchema from './schema/rule.json';
import exprSchema from './schema/expr.json';
import functionWhitelistSchema from './schema/function_whitelist.json';

export interface ValidationError {
  path: string;
  message: string;
  code: string;
  params?: Record<string, unknown>;
}

export interface ValidationResult<T = unknown> {
  ok: boolean;
  data?: T;
  errors: ValidationError[];
}

let cachedAjv: Ajv | null = null;

function buildAjv(): Ajv {
  const ajv = new Ajv({ allErrors: true, strict: false, verbose: true });
  addFormats(ajv);
  ajv.addSchema(drugSchema);
  ajv.addSchema(doseSchema);
  ajv.addSchema(departmentSchema);
  ajv.addSchema(patientAttrSchema);
  ajv.addSchema(exprSchema);
  ajv.addSchema(functionWhitelistSchema);
  ajv.addSchema(ruleSchema); // rule.json 依赖 expr.json
  return ajv;
}

function getAjv(): Ajv {
  if (!cachedAjv) {
    cachedAjv = buildAjv();
  }
  return cachedAjv;
}

function toStructuredErrors(errs: ErrorObject[] | null | undefined): ValidationError[] {
  if (!errs) return [];
  return errs.map((e) => ({
    path: e.instancePath || '/',
    message: e.message || 'schema error',
    code: e.keyword || 'schema',
    params: e.params as Record<string, unknown>,
  }));
}

function runValidate(
  schemaId: string,
  data: unknown,
): ValidationResult {
  const ajv = getAjv();
  const validate = ajv.getSchema(schemaId);
  if (!validate) {
    return { ok: false, errors: [{ path: '/', message: `schema not found: ${schemaId}`, code: 'SCHEMA_MISSING' }] };
  }
  const ok = validate(data) as boolean;
  if (ok) return { ok: true, data, errors: [] };
  return { ok: false, errors: toStructuredErrors(validate.errors) };
}

export function validateRule(rule: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/rule.json', rule);
}

export function validateDrug(drug: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/drug.json', drug);
}

export function validateDepartment(dept: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/department.json', dept);
}

export function validatePatient(patient: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/patient_attr.json', patient);
}

export function validateDose(dose: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/dose.json', dose);
}

export function validateExpression(expr: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/expr.json', expr);
}

export function validateFunctionWhitelist(whitelist: unknown): ValidationResult {
  return runValidate('https://rx-policy-station.local/schema/function_whitelist.json', whitelist);
}

/**
 * 重新构造 ajv 实例（仅在测试或 hot-reload 时使用；生产环境长期复用单例）。
 */
export function resetValidatorCache(): void {
  cachedAjv = null;
}

export const SCHEMA_IDS = {
  drug: 'https://rx-policy-station.local/schema/drug.json',
  dose: 'https://rx-policy-station.local/schema/dose.json',
  department: 'https://rx-policy-station.local/schema/department.json',
  patientAttr: 'https://rx-policy-station.local/schema/patient_attr.json',
  rule: 'https://rx-policy-station.local/schema/rule.json',
  expr: 'https://rx-policy-station.local/schema/expr.json',
  functionWhitelist: 'https://rx-policy-station.local/schema/function_whitelist.json',
} as const;