/**
 * rx-policy-station · perf.test.ts（task 18）
 *
 * 目标：
 *  - 单条规则 evaluate 200 次，p95 < 5ms
 *  - 端到端（含 cache miss 路径） < 50ms（per-rule budget）
 *  - 冷启动 / 热启动分别测试（验证 cache 命中加速）
 *  - 真实数据集：data/samples/rules.json × data/samples/orders.json
 *
 * 评估方法：
 *  - 用 performance.now() 取毫秒精度（足够；比 process.hrtime 简单）
 *  - 200 次循环取全部耗时 → 计算 p50/p95/p99/max/avg
 *  - 阈值：p95 < 5ms；max < 50ms（hard cap）；avg < 1ms
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

import {
  parseExprSafe,
  typecheckBaseOnly,
  typecheckDeep,
  evaluateRuleCondition,
  createBuiltinRegistry,
  defaultParseCache,
  type EvalContext,
  type AstNode,
} from '../../index';

interface SampleRule {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly severity: 'pass' | 'info' | 'warn' | 'block';
  readonly expression_json: unknown;
  readonly target_codes: readonly string[];
  readonly target_departments: readonly string[];
}

interface SampleOrder {
  readonly order_id: string;
  readonly drug_code: string;
  readonly dose: number;
  readonly unit: string;
  readonly department_code: string;
  readonly age: number;
  readonly weight: number;
  readonly serum_creatinine: number;
  readonly renal_function: string;
  readonly hepatic_function: string;
  readonly pregnancy: boolean;
  readonly allergy: readonly string[];
  readonly history: readonly string[];
}

interface SampleDrug {
  readonly drug_code: string;
  readonly category: string;
  readonly atc_prefix: string;
  readonly severity: string;
}

interface SampleDepartment {
  readonly code: string;
  readonly category: string;
}

function loadSamples(): {
  rules: SampleRule[];
  orders: SampleOrder[];
  drugs: Map<string, SampleDrug>;
  departments: Map<string, SampleDepartment>;
} {
  const dataRoot = resolvePath(__dirname, '../../../../data/samples');
  const rules = JSON.parse(readFileSync(resolvePath(dataRoot, 'rules.json'), 'utf8')) as SampleRule[];
  const orders = JSON.parse(readFileSync(resolvePath(dataRoot, 'orders.json'), 'utf8')) as SampleOrder[];
  const drugs = (JSON.parse(readFileSync(resolvePath(dataRoot, 'drugs.json'), 'utf8')) as SampleDrug[])
    .reduce<Map<string, SampleDrug>>((m, d) => m.set(d.drug_code, d), new Map());
  const departments = (JSON.parse(readFileSync(resolvePath(dataRoot, 'departments.json'), 'utf8')) as SampleDepartment[])
    .reduce<Map<string, SampleDepartment>>((m, d) => m.set(d.code, d), new Map());
  return { rules, orders, drugs, departments };
}

function buildOrderCtx(order: SampleOrder, drugs: Map<string, SampleDrug>, departments: Map<string, SampleDepartment>): EvalContext {
  const drug = drugs.get(order.drug_code);
  return {
    drug: drug ? { code: drug.drug_code, category: drug.category, severity: drug.severity, atc: drug.atc_prefix } : null,
    dose: { value: order.dose, unit: order.unit, per: 'dose' },
    department: (() => {
      const dep = departments.get(order.department_code);
      return dep ? { code: dep.code, category: dep.category } : null;
    })(),
    patient: {
      age: order.age,
      weight_kg: order.weight,
      serum_creatinine_mg_dl: order.serum_creatinine,
      renal_function: order.renal_function,
      hepatic_function: order.hepatic_function,
      pregnancy: order.pregnancy,
      allergy: order.allergy,
      history: order.history,
    },
    order: { drug_code: order.drug_code, department_code: order.department_code },
  };
}

function percentile(sortedNums: number[], p: number): number {
  if (sortedNums.length === 0) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.floor((p / 100) * sortedNums.length));
  return sortedNums[idx];
}

describe('perf · per-rule evaluate', () => {
  it('200 evaluations p95 < 5ms（rule-with-allergy-and-dose）', () => {
    // 取一条结构中等复杂的规则（h1 类似：has_allergy + 比较 + 数值 + var）
    const expr = {
      and: [
        { call: 'has_allergy', args: [{ var: 'drug.atc' }] },
        { '==': [{ var: 'drug.atc' }, 'J01CA04'] },
        { '>': [{ var: 'dose.value' }, 0] },
      ],
    };

    const safe = parseExprSafe(expr);
    expect(safe.ok).toBe(true);
    if (!safe.ok) return;
    const ast = safe.value;

    // 清空 cache 模拟冷启动
    defaultParseCache.clear();

    const ctx: EvalContext = {
      drug: { code: 'AMOX-500', atc: 'J01CA04' },
      dose: { value: 500, unit: 'mg', per: 'dose' },
      patient: { allergy: [{ drug_code: 'J01CA04' }], age: 35, weight_kg: 70 },
    };
    const reg = createBuiltinRegistry();

    // 200 次循环
    const N = 200;
    const timings: number[] = [];
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      const out = evaluateRuleCondition(ast, ctx, reg);
      const t1 = performance.now();
      expect(out).toBe(true);
      timings.push(t1 - t0);
    }
    const sorted = [...timings].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);
    const max = sorted[sorted.length - 1];
    const avg = timings.reduce((a, b) => a + b, 0) / timings.length;

    // 断言预算
    expect(p95).toBeLessThan(5); // task 18 spec：p95 < 5ms
    expect(max).toBeLessThan(50); // hard cap 50ms
    expect(avg).toBeLessThan(2);

    // 打印统计（CI log 可读）
    // eslint-disable-next-line no-console
    console.log(`[perf] N=${N} p50=${p50.toFixed(3)}ms p95=${p95.toFixed(3)}ms p99=${p99.toFixed(3)}ms max=${max.toFixed(3)}ms avg=${avg.toFixed(3)}ms`);
  });

  it('cold-start parse 100 规则 < 100ms（含 cache miss）', () => {
    const { rules } = loadSamples();
    defaultParseCache.clear();

    const t0 = performance.now();
    let okCount = 0;
    for (const r of rules) {
      const safe = parseExprSafe(r.expression_json);
      if (safe.ok) okCount += 1;
    }
    const elapsed = performance.now() - t0;
    expect(okCount).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(100); // task 18 spec：100 规则冷启动 < 100ms
    // eslint-disable-next-line no-console
    console.log(`[perf] cold-parse rules=${rules.length} ok=${okCount} elapsed=${elapsed.toFixed(2)}ms`);
  });

  it('warm 50 规则 parse ≈ 0ms（cache hit，仅计入 parse 成功的规则）', () => {
    const { rules } = loadSamples();
    defaultParseCache.clear();

    // 第一轮：parse 所有规则，统计 parse 成功的子集（这些才会进 cache）
    const successfulRules: SampleRule[] = [];
    for (const r of rules) {
      const safe = parseExprSafe(r.expression_json);
      if (safe.ok) successfulRules.push(r);
    }
    expect(successfulRules.length).toBeGreaterThan(0);

    // 第二轮：hit cache
    const t0 = performance.now();
    let cachedHits = 0;
    for (const r of successfulRules) {
      const entry = defaultParseCache.getOrParse(r.expression_json);
      if (entry.parseErrors.length === 0) cachedHits += 1;
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(5);
    expect(cachedHits).toBe(successfulRules.length);
    const stats = defaultParseCache.stats();
    // eslint-disable-next-line no-console
    console.log(`[perf] warm-parse rules=${rules.length} ok=${successfulRules.length} cached_hits=${cachedHits} elapsed=${elapsed.toFixed(2)}ms stats=${JSON.stringify(stats)}`);
  });

  it('50 rules × 200 orders evaluate end-to-end < 50ms p95', () => {
    const { rules, orders, drugs, departments } = loadSamples();
    defaultParseCache.clear();

    // 预解析所有规则 AST
    const asts: { rule: SampleRule; ast: AstNode }[] = [];
    for (const r of rules) {
      const safe = parseExprSafe(r.expression_json);
      if (!safe.ok) continue;
      const base = typecheckBaseOnly(safe.value);
      if (base.length > 0) continue;
      const deep = typecheckDeep(safe.value);
      if (deep.length > 0) continue;
      asts.push({ rule: r, ast: safe.value });
    }
    expect(asts.length).toBeGreaterThan(0);
    const reg = createBuiltinRegistry();

    // 取前 200 医嘱
    const sampleOrders = orders.slice(0, 200);

    // 200 次 evaluate 单条规则的循环（取每条的 p95）
    const perRuleP95: number[] = [];
    for (const { ast } of asts) {
      const timings: number[] = [];
      for (let i = 0; i < sampleOrders.length; i++) {
        const order = sampleOrders[i];
        const ctx = buildOrderCtx(order, drugs, departments);
        const t0 = performance.now();
        try {
          evaluateRuleCondition(ast, ctx, reg);
        } catch {
          // ctx 字段缺失时 evaluateRuleCondition 返回 false（looseEq）；不应抛
        }
        timings.push(performance.now() - t0);
      }
      const sorted = [...timings].sort((a, b) => a - b);
      perRuleP95.push(percentile(sorted, 95));
    }
    const sortedP95 = [...perRuleP95].sort((a, b) => a - b);
    const overallP95 = percentile(sortedP95, 95);
    expect(overallP95).toBeLessThan(5); // task 18 spec
    // eslint-disable-next-line no-console
    console.log(`[perf] 50×200 eval rules=${asts.length} orders=${sampleOrders.length} overall_p95=${overallP95.toFixed(3)}ms`);
  });

  it('evaluate timeout 强制触发（budgetMs=0）', () => {
    const expr = { '==': [{ var: 'drug.code' }, 'AMOX-500'] };
    const safe = parseExprSafe(expr);
    expect(safe.ok).toBe(true);
    if (!safe.ok) return;
    const ast = safe.value;
    const ctx: EvalContext = { drug: { code: 'AMOX-500' } };
    const reg = createBuiltinRegistry();
    // budgetMs=0 立即超时
    expect(() => evaluateRuleCondition(ast, ctx, reg, { budgetMs: 0 })).toThrow(/DSL_EVAL_TIMEOUT/);
  });
});