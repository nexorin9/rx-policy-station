/**
 * parser.test.ts
 *
 * 覆盖三层：parse / typecheck / evaluate。
 * 每个 happy fixture 同时验证 parse + typecheck + evaluate。
 * 每个 edge fixture 验证具体的 expectedCodes 与 typecheckPass 行为。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import {
  parseExpr,
  parseExprSafe,
  ParseFailure,
} from '../parse';
import { typecheck, DEFAULT_TYPE_CHECK_CTX } from '../typecheck';
import {
  evaluate,
  evaluateRuleCondition,
  BuiltinFunctionRegistry,
  EVAL_DEFAULT_CTX,
  EvalError,
  type EvalContext,
  type FunctionRegistry,
} from '../evaluate';
import type { FunctionSignature } from '../ast';
import { happyFixtures, findHappy } from './fixtures/happy';
import { edgeFixtures, findEdge } from './fixtures/edge';

// 内置函数实现（task 7 MVP 占位；task 8/19 替换）
function buildRegistry(): FunctionRegistry {
  const reg = new BuiltinFunctionRegistry();
  // has_allergy(ctx, args) → allergy_class_atc_prefix in args[0]
  const hasAllergySig: FunctionSignature = {
    name: 'has_allergy',
    params: [{ name: 'atc_or_code', type: 'string', required: true }],
    returns: 'boolean',
    sideEffects: 'read_patient_ctx',
  };
  reg.register('has_allergy', hasAllergySig, (_ctx: EvalContext, args: unknown[]) => {
    const patient = (_ctx as EvalContext).patient as Record<string, unknown> | null | undefined;
    if (!patient) return false;
    const allergyPrefix = patient.allergy_class_atc_prefix as string | undefined;
    const allergy = (patient.allergy as string[]) || [];
    const atc = args[0] as string;
    if (!atc) return false;
    if (allergyPrefix && atc.startsWith(allergyPrefix)) return true;
    return allergy.includes(atc);
  });

  // in_history(ctx, args) → patient.history contains args[0]
  reg.register(
    'in_history',
    {
      name: 'in_history',
      params: [{ name: 'code', type: 'string', required: true }],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, args: unknown[]) => {
      const patient = ctx.patient as { history?: string[] } | null | undefined;
      return !!patient?.history?.includes(args[0] as string);
    },
  );

  // creatinine_clearance(ctx) → Cockcroft-Gault ml/min
  reg.register(
    'creatinine_clearance',
    {
      name: 'creatinine_clearance',
      params: [],
      returns: 'number',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, _args: unknown[]) => {
      const p = ctx.patient as
        | { age?: number; weight_kg?: number; serum_creatinine_mg_dl?: number }
        | null
        | undefined;
      if (!p?.age || !p?.weight_kg || !p?.serum_creatinine_mg_dl) return Number.NaN;
      const cr = ((140 - p.age) * p.weight_kg) / (72 * p.serum_creatinine_mg_dl);
      return p && (p as { sex?: string }).sex === 'female' ? cr * 0.85 : cr;
    },
  );

  // is_liver_compromised(ctx) → hepatic_function in B/C
  reg.register(
    'is_liver_compromised',
    {
      name: 'is_liver_compromised',
      params: [],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, _args: unknown[]) => {
      const p = ctx.patient as { hepatic_function?: string } | null | undefined;
      return p?.hepatic_function === 'B' || p?.hepatic_function === 'C';
    },
  );

  // is_pregnant(ctx) → pregnancy true
  reg.register(
    'is_pregnant',
    {
      name: 'is_pregnant',
      params: [],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, _args: unknown[]) => !!((ctx.patient as { pregnancy?: boolean })?.pregnancy),
  );

  // within_trimester(ctx, n)
  reg.register(
    'within_trimester',
    {
      name: 'within_trimester',
      params: [{ name: 'trimester', type: 'integer', required: true }],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, args: unknown[]) =>
      (ctx.patient as { trimester?: number })?.trimester === (args[0] as number),
  );

  // within_age_range(ctx, lo, hi)
  reg.register(
    'within_age_range',
    {
      name: 'within_age_range',
      params: [
        { name: 'lo', type: 'number', required: true },
        { name: 'hi', type: 'number', required: true },
      ],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, args: unknown[]) => {
      const age = (ctx.patient as { age?: number })?.age;
      if (typeof age !== 'number') return false;
      return age >= (args[0] as number) && age <= (args[1] as number);
    },
  );

  // within_department(ctx, code)
  reg.register(
    'within_department',
    {
      name: 'within_department',
      params: [{ name: 'department_code', type: 'string', required: true }],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (ctx: EvalContext, args: unknown[]) =>
      (ctx.department as { code?: string })?.code === (args[0] as string),
  );

  // is_restricted_drug(ctx, drug_code, payer, restriction_type)
  reg.register(
    'is_restricted_drug',
    {
      name: 'is_restricted_drug',
      params: [
        { name: 'drug_code', type: 'string', required: true },
        { name: 'payer', type: 'string', required: true },
        { name: 'restriction_type', type: 'string', required: true },
      ],
      returns: 'boolean',
      sideEffects: 'read_kb',
    },
    (_ctx: EvalContext, args: unknown[]) => {
      const [_drugCode, payer, restriction] = args;
      return payer === 'self-pay' && restriction === 'hospital_level';
    },
  );

  // dose_within_period(ctx, value, limit)
  reg.register(
    'dose_within_period',
    {
      name: 'dose_within_period',
      params: [
        { name: 'dose_value', type: 'number', required: true },
        { name: 'period_value', type: 'number', required: true },
      ],
      returns: 'boolean',
      sideEffects: 'read_patient_ctx',
    },
    (_ctx: EvalContext, args: unknown[]) => (args[0] as number) <= (args[1] as number),
  );

  return reg;
}

describe('DSL parser / typecheck / evaluator', () => {
  let registry: FunctionRegistry;

  beforeAll(() => {
    registry = buildRegistry();
  });

  describe('happy-path fixtures', () => {
    it('all happy fixtures are non-empty', () => {
      expect(happyFixtures.length).toBeGreaterThanOrEqual(5);
    });

    it.each(happyFixtures.map((f) => [f.id, f]))('%s: parse + typecheck + evaluate', (_id, fx) => {
      const ast = parseExpr(fx.expr);
      expect(ast).toBeDefined();

      const typeErrors = typecheck(ast, DEFAULT_TYPE_CHECK_CTX);
      expect(typeErrors).toEqual([]);

      const result = evaluateRuleCondition(ast, fx.ctx as EvalContext, registry);
      expect(result).toBe(fx.expectedResult);
    });

    it('h1 is reproducible across multiple parse calls', () => {
      const fx = findHappy('h1-antibiotic-and-allergy')!;
      const a1 = parseExpr(fx.expr);
      const a2 = parseExpr(fx.expr);
      expect(JSON.stringify(a1)).toBe(JSON.stringify(a2));
    });
  });

  describe('edge fixtures', () => {
    it('all edge fixtures are non-empty', () => {
      expect(edgeFixtures.length).toBeGreaterThanOrEqual(6);
    });

    it('e1-empty-rule: parse returns errors', () => {
      const fx = findEdge('e1-empty-rule')!;
      const r = parseExprSafe(fx.expr);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        const codes = r.errors.map((e) => e.code);
        for (const code of fx.expectedCodes) {
          expect(codes).toContain(code);
        }
      }
    });

    it('e2-multi-top-keys: parse flags', () => {
      const fx = findEdge('e2-multi-top-keys')!;
      const r = parseExprSafe(fx.expr);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.errors.some((e) => e.code === 'DSL_PARSE_MULTI_KEY')).toBe(true);
      }
    });

    it('e3-type-mismatch: parse OK but typecheck fails', () => {
      const fx = findEdge('e3-type-mismatch')!;
      const ast = parseExpr(fx.expr);
      const errs = typecheck(ast);
      const codes = errs.map((e) => e.code);
      for (const c of fx.expectedCodes) expect(codes).toContain(c);
    });

    it('e4-unauthorized-function: parse flags', () => {
      const fx = findEdge('e4-unauthorized-function')!;
      const r = parseExprSafe(fx.expr);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.errors.some((e) => e.code === 'DSL_PARSE_CALL_NOT_WHITELISTED')).toBe(true);
      }
    });

    it('e5-unknown-drug: parse OK, typecheck fails on variable', () => {
      const fx = findEdge('e5-unknown-drug')!;
      const ast = parseExpr(fx.expr);
      const errs = typecheck(ast);
      expect(errs.some((e) => e.code === 'DSL_UNKNOWN_VARIABLE')).toBe(true);
    });

    it('e6-kb-version-mismatch: typecheck passes but evaluate throws (unregistered function)', () => {
      const fx = findEdge('e6-kb-version-mismatch')!;
      const ast = parseExpr(fx.expr);
      const tErrs = typecheck(ast);
      expect(tErrs).toEqual([]);
      const emptyRegistry: FunctionRegistry = {
        get: () => undefined,
        has: () => false,
        signatures: () => [],
      };
      expect(() =>
        evaluate(ast as never, fx.ctx as EvalContext, emptyRegistry),
      ).toThrowError(EvalError);
    });

    it('e7-null-in-arith: evaluate returns false (missing field → false)', () => {
      const fx = findEdge('e7-null-in-arith')!;
      const ast = parseExpr(fx.expr);
      const tErrs = typecheck(ast);
      expect(tErrs).toEqual([]);
      const r = evaluate(ast as never, fx.ctx as EvalContext, registry);
      expect(r).toBe(false);
    });

    it('e8-nested-and-not-bool: typecheck rejects', () => {
      const fx = findEdge('e8-nested-and-not-bool')!;
      const ast = parseExpr(fx.expr);
      const errs = typecheck(ast);
      expect(errs.some((e) => e.code === 'DSL_LOGICAL_NON_BOOLEAN')).toBe(true);
    });

    it('e9-in-non-array-right: typecheck rejects', () => {
      const fx = findEdge('e9-in-non-array-right')!;
      const ast = parseExpr(fx.expr);
      const errs = typecheck(ast);
      expect(errs.some((e) => e.code === 'DSL_TYPE_MISMATCH')).toBe(true);
    });
  });

  describe('AST shape sanity', () => {
    it('literal kind is preserved', () => {
      const ast = parseExpr(42);
      expect(ast.kind).toBe('literal');
      if (ast.kind === 'literal') expect(ast.value).toBe(42);
    });

    it('variable kind carries the path', () => {
      const ast = parseExpr({ var: 'drug.atc' });
      expect(ast.kind).toBe('var');
      if (ast.kind === 'var') expect(ast.name).toBe('drug.atc');
    });

    it('op kind carries operator + children', () => {
      const ast = parseExpr({ '==': [1, 1] });
      expect(ast.kind).toBe('op');
      if (ast.kind === 'op') expect(ast.op).toBe('==');
    });

    it('ParseFailure is thrown when errors accumulate', () => {
      expect(() => parseExpr({ call: 'no_such_func', args: [] })).toThrowError(ParseFailure);
    });
  });

  describe('ctx safety', () => {
    it('evaluate handles EVAL_DEFAULT_CTX gracefully (returns null/undefined)', () => {
      const ast = parseExpr({ '==': [{ var: 'drug.code' }, 'X'] });
      const r = evaluate(ast as never, EVAL_DEFAULT_CTX, registry);
      expect(r).toBe(false); // drug.code undefined → false
    });
  });
});
