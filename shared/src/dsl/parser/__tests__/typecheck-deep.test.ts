/**
 * typecheck-deep.test.ts (task 17)
 *
 * 覆盖：
 *   - happy-path 通过（与 task 7 happyFixtures 联动；确保扩展后无回归）
 *   - 6+ 边界 fixture 全部按预期被拒绝/接受
 *   - unify 类型推导的正确性（独立 unit tests）
 *   - 错误码集合符合 task 17 errors.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import {
  parseExpr,
  parseExprSafe,
  typecheck,
  typecheckBaseOnly,
  typecheckDeep,
  DSL_ERROR_CODES,
  unify,
  buildUnifyContext,
  DEFAULT_TYPE_CHECK_CTX,
  type UnifyError,
} from '@rxps/shared';
import type { FunctionSignature } from '@rxps/shared';
import { happyFixtures, findHappy } from './fixtures/happy';
import { edgeFixtures, findEdge } from './fixtures/edge';

describe('DSL typecheck (task 17 · 深度 unify)', () => {
  // ---------------- happy-path 回归 ----------------

  describe('happy-path regression', () => {
    it('all happy fixtures pass typecheck (base + deep)', () => {
      for (const fx of happyFixtures) {
        const ast = parseExpr(fx.expr);
        const errs = typecheck(ast);
        expect(errs, `fixture ${fx.id} should have no typecheck errors`).toEqual([]);
      }
    });

    it('h1-antibiotic-and-allergy: base + deep all pass', () => {
      const fx = findHappy('h1-antibiotic-and-allergy')!;
      const ast = parseExpr(fx.expr);
      expect(typecheckBaseOnly(ast)).toEqual([]);
      expect(typecheckDeep(ast)).toEqual([]);
    });

    it('h2-renal-dose-limit: base + deep all pass', () => {
      const fx = findHappy('h2-renal-dose-limit')!;
      const ast = parseExpr(fx.expr);
      expect(typecheckBaseOnly(ast)).toEqual([]);
      expect(typecheckDeep(ast)).toEqual([]);
    });
  });

  // ---------------- 边界 fixture 验证 ----------------

  describe('edge fixtures: parse/typecheck rejection', () => {
    it('all 11 edge fixtures are non-empty', () => {
      expect(edgeFixtures.length).toBeGreaterThanOrEqual(6);
    });

    it.each(
      edgeFixtures.map((f) => [f.id, f] as const),
    )('%s: expected behavior (%s)', (_id, fx) => {
      const safe = parseExprSafe(fx.expr);
      if (fx.typecheckPass) {
        // typecheckPass 期望通过：parse 必须成功 + typecheck 必须无错
        // expectedCodes 仅供后续 evaluate 阶段验证，本测试只检查 typecheck 阶段
        expect(safe.ok, `fixture ${fx.id} should parse OK`).toBe(true);
        if (!safe.ok) return;
        const errs = typecheck(safe.value);
        expect(errs, `fixture ${fx.id} should pass typecheck (base+deep)`).toEqual([]);
      } else {
        // typecheckPass 期望拒绝：parse 失败 OR typecheck 失败
        if (safe.ok) {
          // parse OK：必须 typecheck 失败
          const errs = typecheck(safe.value);
          const codes = errs.map((e) => e.code);
          for (const expected of fx.expectedCodes) {
            expect(
              codes,
              `fixture ${fx.id} expects code ${expected}; got ${JSON.stringify(codes)}`,
            ).toContain(expected);
          }
        } else {
          // parse 失败：parse errors 必须包含 expectedCodes
          for (const expected of fx.expectedCodes) {
            expect(
              safe.errors.some((e) => e.code === expected),
              `fixture ${fx.id} expects parse error ${expected}; got ${JSON.stringify(safe.errors.map((e) => e.code))}`,
            ).toBe(true);
          }
        }
      }
    });
  });

  // ---------------- 独立 unit tests：unify 行为 ----------------

  describe('unify: direct API tests', () => {
    let validPaths: Set<string>;
    let fnIndex: Map<string, FunctionSignature>;

    beforeAll(() => {
      validPaths = new Set<string>();
      for (const src of DEFAULT_TYPE_CHECK_CTX.ctxSchema.sources) {
        for (const f of src.fields) validPaths.add(f.path);
      }
      fnIndex = new Map<string, FunctionSignature>();
      for (const f of DEFAULT_TYPE_CHECK_CTX.functions) fnIndex.set(f.name, f);
    });

    it('empty rule body (root literal false) → DSL_UNIFY_FAILURE', () => {
      const ast = parseExpr(false);
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      const codes = errs.map((e) => e.code);
      expect(codes).toContain(DSL_ERROR_CODES.DSL_UNIFY_FAILURE);
    });

    it('null literal in arith position is caught at parse time (DSL_PARSE_NULL_OR_UNDEFINED)', () => {
      // 解析器拒绝 null literal → DSL_PARSE_NULL_OR_UNDEFINED
      // 在更深的 typecheck 之前先被 parse 拒绝
      const safe = parseExprSafe({ '+': [null, 1] });
      expect(safe.ok).toBe(false);
      if (!safe.ok) {
        expect(safe.errors.some((e) => e.code === 'DSL_PARSE_NULL_OR_UNDEFINED')).toBe(true);
      }
    });

    it('dose unit mismatch: + "mg" with "ml" → DSL_DOSE_UNIT_MISMATCH', () => {
      const ast = parseExpr({ '+': ['mg', 'ml'] });
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      const codes = errs.map((e) => e.code);
      expect(codes).toContain(DSL_ERROR_CODES.DSL_DOSE_UNIT_MISMATCH);
    });

    it('variable referenced > 8 times (via repeated == in and list) → DSL_CYCLE_REF', () => {
      // 5 个 and 子节点，每个含 2 个 var 引用 → 共 10 个 var 引用 > 8
      const ast = parseExpr({
        and: [
          { '==': [{ var: 'drug.code' }, { var: 'drug.code' }] },
          { '==': [{ var: 'drug.code' }, { var: 'drug.code' }] },
          { '==': [{ var: 'drug.code' }, { var: 'drug.code' }] },
          { '==': [{ var: 'drug.code' }, { var: 'drug.code' }] },
          { '==': [{ var: 'drug.code' }, { var: 'drug.code' }] },
        ],
      });
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      const codes = errs.map((e) => e.code);
      expect(codes).toContain(DSL_ERROR_CODES.DSL_CYCLE_REF);
    });

    it('happy: drug.code == "X" passes unify', () => {
      const ast = parseExpr({ '==': [{ var: 'drug.code' }, 'AMOX-500'] });
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      expect(errs).toEqual([]);
    });

    it('happy: dose.value + 100 (literal number) passes unify', () => {
      const ast = parseExpr({ '+': [{ var: 'dose.value' }, 100] });
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      expect(errs).toEqual([]);
    });

    it('function call returns its sig.returns (creatinine_clearance → number)', () => {
      const ast = parseExpr({ '<': [{ call: 'creatinine_clearance', args: [] }, 30] });
      const ctx = buildUnifyContext(validPaths, fnIndex);
      const errs = unify(ast, ctx);
      expect(errs).toEqual([]);
    });
  });

  // ---------------- 错误码集合完整性 ----------------

  describe('DSL_ERROR_CODES export', () => {
    it('contains all required task 17 codes', () => {
      expect(DSL_ERROR_CODES.DSL_TYPE_MISMATCH).toBe('DSL_TYPE_MISMATCH');
      expect(DSL_ERROR_CODES.DSL_UNKNOWN_FUNCTION).toBe('DSL_UNKNOWN_FUNCTION');
      expect(DSL_ERROR_CODES.DSL_UNKNOWN_DRUG).toBe('DSL_UNKNOWN_DRUG');
      expect(DSL_ERROR_CODES.DSL_CYCLE_REF).toBe('DSL_CYCLE_REF');
      expect(DSL_ERROR_CODES.DSL_NULL_IN_ARITH).toBe('DSL_NULL_IN_ARITH');
    });
  });
});
