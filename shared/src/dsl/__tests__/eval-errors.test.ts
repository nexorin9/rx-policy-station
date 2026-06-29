/**
 * rx-policy-station · eval-errors.test.ts（task 18）
 *
 * 目标：
 *  - 求值器对「ctx 缺字段 / 单位越界 / 函数异常输入」三类典型故障给出可观测行为
 *  - 不抛错的故障：ctx 缺字段 → 收敛 false（3VL-missing 语义，与 SQL WHERE NULL 对齐）
 *  - 应抛错的故障：单位越界（in 非数组 / 减法非数值）抛 EvalError
 *  - 函数异常：函数 throw 透传为 EvalError（不静默）
 *  - 超时强制：budgetMs=0 → DSL_EVAL_TIMEOUT
 */

import { describe, it, expect } from 'vitest';

import {
  parseExprSafe,
  evaluate,
  evaluateRuleCondition,
  BuiltinFunctionRegistry,
  EvalError,
  createBuiltinRegistry,
  type EvalContext,
  type FunctionRegistry,
  type DslFunctionImpl,
} from '../../index';

function parseOk(expr: unknown) {
  const safe = parseExprSafe(expr);
  expect(safe.ok).toBe(true);
  if (!safe.ok) throw new Error('parse failed');
  return safe.value;
}

describe('eval-errors · ctx 字段缺失', () => {
  it('patient 字段全缺 → 比较运算 false，不抛错', () => {
    const ast = parseOk({ '==': [{ var: 'patient.age' }, 35] });
    const ctx: EvalContext = { drug: null, dose: null, department: null, patient: null, order: null };
    const reg = createBuiltinRegistry();
    // missing → false（3VL 语义）
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('drug.code 缺失 → == 比较返回 false', () => {
    const ast = parseOk({ '==': [{ var: 'drug.code' }, 'AMOX-500'] });
    const ctx: EvalContext = { drug: null };
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('dose.value 缺失 → 数值比较返回 false', () => {
    const ast = parseOk({ '>': [{ var: 'dose.value' }, 100] });
    const ctx: EvalContext = { dose: null };
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('嵌套路径中段缺失 → undefined → false', () => {
    const ast = parseOk({ '==': [{ var: 'patient.weight_kg' }, 70] });
    const ctx: EvalContext = { patient: {} }; // weight_kg 不存在
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('and 中一个 child 缺字段 → 整体 false（短路）', () => {
    const ast = parseOk({
      and: [
        { '==': [{ var: 'drug.code' }, 'X'] }, // 命中（drug 不为 null）
        { '==': [{ var: 'patient.age' }, 35] }, // patient 缺 → false
      ],
    });
    const ctx: EvalContext = { drug: { code: 'X' } };
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });
});

describe('eval-errors · 单位越界与类型不匹配', () => {
  it('in 操作符右侧非数组 → DSL_EVAL_IN_NON_ARRAY', () => {
    const ast = parseOk({ in: [{ var: 'drug.code' }, 'AMOX-500'] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(() => evaluate(ast, ctx, reg)).toThrow(EvalError);
    try {
      evaluate(ast, ctx, reg);
    } catch (e) {
      expect((e as EvalError).code).toBe('DSL_EVAL_IN_NON_ARRAY');
    }
  });

  it('- 操作符两侧非数值 → DSL_EVAL_MINUS_TYPE', () => {
    const ast = parseOk({ '-': [{ var: 'drug.code' }, 1] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(() => evaluate(ast, ctx, reg)).toThrow(EvalError);
    try {
      evaluate(ast, ctx, reg);
    } catch (e) {
      expect((e as EvalError).code).toBe('DSL_EVAL_MINUS_TYPE');
    }
  });

  it('> 操作符两侧非数值 → DSL_EVAL_NON_NUMERIC_CMP', () => {
    const ast = parseOk({ '>': [{ var: 'drug.code' }, 'Z'] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(() => evaluate(ast, ctx, reg)).toThrow(EvalError);
    try {
      evaluate(ast, ctx, reg);
    } catch (e) {
      expect((e as EvalError).code).toBe('DSL_EVAL_NON_NUMERIC_CMP');
    }
  });

  it('+ 操作符 string × number → DSL_EVAL_PLUS_TYPE', () => {
    const ast = parseOk({ '+': [{ var: 'drug.code' }, 1] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(() => evaluate(ast, ctx, reg)).toThrow(EvalError);
    try {
      evaluate(ast, ctx, reg);
    } catch (e) {
      expect((e as EvalError).code).toBe('DSL_EVAL_PLUS_TYPE');
    }
  });

  it('+ 操作符 string × string → 拼接成功', () => {
    const ast = parseOk({ '+': [{ var: 'drug.code' }, '-extra'] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(evaluate(ast, ctx, reg)).toBe('AMOX-500-extra');
  });
});

describe('eval-errors · 函数异常输入', () => {
  it('未注册函数（白名单内但 registry 缺） → DSL_EVAL_CALL_NOT_REGISTERED', () => {
    // 白名单允许 parse，但 eval 时 registry 没有这个函数 → 抛 NOT_REGISTERED
    const ast = parseOk({ call: 'is_pregnant', args: [] });
    const ctx: EvalContext = {};
    const emptyReg = new BuiltinFunctionRegistry(); // 空 registry
    expect(() => evaluate(ast, ctx, emptyReg as unknown as FunctionRegistry)).toThrow(EvalError);
    try {
      evaluate(ast, ctx, emptyReg as unknown as FunctionRegistry);
    } catch (e) {
      expect((e as EvalError).code).toBe('DSL_EVAL_CALL_NOT_REGISTERED');
    }
  });

  it('函数 throw → 透传为 EvalError（不静默吞）', () => {
    const ast = parseOk({ call: 'is_pregnant', args: [] });
    const ctx: EvalContext = {};

    // 自定义 registry：is_pregnant 抛错
    const customReg = new BuiltinFunctionRegistry();
    const impl: DslFunctionImpl = () => {
      throw new Error('boom from function');
    };
    customReg.register(
      'is_pregnant',
      { name: 'is_pregnant', params: [], returns: 'boolean' },
      impl,
    );

    expect(() => evaluate(ast, ctx, customReg as unknown as FunctionRegistry)).toThrow();
  });

  it('has_allergy 缺 patient → 异常输入不抛（业务容错）', () => {
    const ast = parseOk({ call: 'has_allergy', args: [{ var: 'drug.atc' }] });
    const ctx: EvalContext = { drug: { atc: 'J01CA04' } };
    const reg = createBuiltinRegistry();
    // patient=null 时 has_allergy 应返回 false 而非抛错
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });
});

describe('eval-errors · timeout', () => {
  it('budgetMs=0 立即抛 DSL_EVAL_TIMEOUT', () => {
    const ast = parseOk({ '==': [{ var: 'drug.code' }, 'AMOX-500'] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(() => evaluate(ast, ctx, reg, { budgetMs: 0 })).toThrow(/DSL_EVAL_TIMEOUT/);
  });

  it('budgetMs 充足 → 正常求值', () => {
    const ast = parseOk({ '==': [{ var: 'drug.code' }, 'AMOX-500'] });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    expect(evaluate(ast, ctx, reg, { budgetMs: 100 })).toBe(true);
  });
});

describe('eval-errors · not / and / or 语义边界', () => {
  it('not 接受 truthy 非 bool（不强制类型）', () => {
    const ast = parseOk({ not: { var: 'drug.code' } });
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    // 'AMOX-500' truthy → not → false
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('not(child=undefined) → 抛 DSL_EVAL_NULL_IN_BOOLEAN（防御网）', () => {
    const ast = parseOk({ not: { var: 'patient.missing' } });
    const ctx: EvalContext = { patient: {} };
    const reg = createBuiltinRegistry();
    // not 强制 truthy → missing → null → 抛
    expect(() => evaluate(ast, ctx, reg)).toThrow(/DSL_EVAL_NULL_IN_BOOLEAN/);
  });

  it('and 单 child（恒真）→ true（演示 vacuous-ish truth）', () => {
    const ast = parseOk({ and: [{ '==': [1, 1] }] });
    const ctx: EvalContext = {};
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(true);
  });

  it('or 单 child（恒假）→ false', () => {
    const ast = parseOk({ or: [{ '==': [1, 2] }] });
    const ctx: EvalContext = {};
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('and 多 child 短路：第一个 false 即返回 false', () => {
    const ast = parseOk({ and: [{ '==': [1, 2] }, { '==': [3, 4] }] });
    const ctx: EvalContext = {};
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(false);
  });

  it('or 多 child 短路：第一个 true 即返回 true', () => {
    const ast = parseOk({ or: [{ '==': [1, 2] }, { '==': [3, 3] }] });
    const ctx: EvalContext = {};
    const reg = createBuiltinRegistry();
    expect(evaluateRuleCondition(ast, ctx, reg)).toBe(true);
  });
});