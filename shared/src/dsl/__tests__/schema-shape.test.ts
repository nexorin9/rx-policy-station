/**
 * rx-policy-station · shared · JSON Schema shape 测试
 *
 * 覆盖：
 *  1. ajv 能加载全部 7 份 JSON Schema（编译成功）
 *  2. valid fixtures 全部通过 shape 校验
 *  3. invalid fixtures 全部被拒（errors[] 非空）
 *  4. 跨 schema 一致性 — function_whitelist.functions[*].name 必须出现在 expr.fn_call.properties.call.enum 中
 *  5. 错误结构 — {path, message, code} 形态稳定
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  validateRule,
  validateDrug,
  validateDepartment,
  validatePatient,
  validateDose,
  validateFunctionWhitelist,
} from '../validator';

const fixturesDir = resolve(__dirname, 'fixtures');

function load(name: string): unknown {
  return JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf-8'));
}

describe('JSON Schema shape (task 6)', () => {
  describe('ajv loader', () => {
    it('validates a valid rule fixture (R0001)', () => {
      const r = validateRule(load('valid/rule.json'));
      expect(r.ok).toBe(true);
      expect(r.errors).toEqual([]);
    });

    it('validates a valid drug fixture', () => {
      const r = validateDrug(load('valid/drug.json'));
      expect(r.ok).toBe(true);
    });

    it('validates a valid department fixture', () => {
      const r = validateDepartment(load('valid/department.json'));
      expect(r.ok).toBe(true);
    });

    it('validates a valid patient fixture', () => {
      const r = validatePatient(load('valid/patient.json'));
      expect(r.ok).toBe(true);
    });

    it('validates a valid dose fixture', () => {
      const r = validateDose(load('valid/dose.json'));
      expect(r.ok).toBe(true);
    });

    it('validates a valid function_whitelist fixture', () => {
      const r = validateFunctionWhitelist(load('valid/function_whitelist.json'));
      expect(r.ok).toBe(true);
    });
  });

  describe('invalid fixtures rejected', () => {
    it('rejects an invalid rule fixture (id pattern, op ===, eval injection, empty arrays, bad kb version)', () => {
      const r = validateRule(load('invalid/rule.json'));
      expect(r.ok).toBe(false);
      // 多字段错误：pattern / enum / not / minItems / pattern
      expect(r.errors.length).toBeGreaterThan(2);
      const codes = new Set(r.errors.map((e) => e.code));
      expect(codes.has('pattern')).toBe(true);
      expect(codes.has('enum')).toBe(true);
    });

    it('rejects an invalid drug fixture (bad code/name/category/severity/unit)', () => {
      const r = validateDrug(load('invalid/drug.json'));
      expect(r.ok).toBe(false);
      expect(r.errors.length).toBeGreaterThan(0);
    });

    it('rejects an invalid department fixture (lowercase code, unknown level)', () => {
      const r = validateDepartment(load('invalid/department.json'));
      expect(r.ok).toBe(false);
    });

    it('rejects an invalid patient fixture (PII leak in patient_hash, negative age, unknown renal)', () => {
      const r = validatePatient(load('invalid/patient.json'));
      expect(r.ok).toBe(false);
      const codes = new Set(r.errors.map((e) => e.code));
      expect(codes.has('pattern') || codes.has('enum')).toBe(true);
    });

    it('rejects an invalid dose fixture (negative value, unknown unit, unknown per)', () => {
      const r = validateDose(load('invalid/dose.json'));
      expect(r.ok).toBe(false);
    });

    it('rejects an invalid function_whitelist (evil_eval not in whitelist)', () => {
      const r = validateFunctionWhitelist(load('invalid/function_whitelist.json'));
      expect(r.ok).toBe(false);
    });
  });

  describe('error structure stability', () => {
    it('errors carry {path, message, code}', () => {
      const r = validateDrug(load('invalid/drug.json'));
      expect(r.errors.length).toBeGreaterThan(0);
      for (const e of r.errors) {
        expect(typeof e.path).toBe('string');
        expect(typeof e.message).toBe('string');
        expect(typeof e.code).toBe('string');
      }
    });
  });

  describe('cross-schema consistency', () => {
    it('function_whitelist.functions[*].name ⊆ expr.fn_call.properties.call.enum', () => {
      const wl = load('valid/function_whitelist.json') as { functions: Array<{ name: string }> };
      const exprSchema = JSON.parse(
        readFileSync(resolve(__dirname, '../schema/expr.json'), 'utf-8'),
      ) as {
        definitions: {
          fn_call: { properties: { call: { enum: string[] } } };
        };
      };
      const allowed = new Set(exprSchema.definitions.fn_call.properties.call.enum);
      for (const fn of wl.functions) {
        expect(allowed.has(fn.name)).toBe(true);
      }
    });
  });
});