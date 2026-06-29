#!/usr/bin/env -S node --experimental-strip-types
/**
 * rx-policy-station · eval/bench/perf.ts
 *
 * 性能 benchmark：
 *   - 单条规则 evaluate × 200 次（per-rule perf）
 *   - 端到端（200 医嘱 × 50 规则 evaluate）
 *   - 断言 per-rule p95 < 5ms，end-to-end p95 < 100ms
 *   - 输出 eval/bench/perf-report.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseExpr,
  evaluate,
  createBuiltinRegistry,
} from '@rxps/shared';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'fixtures');
const OUT = join(HERE, 'perf-report.json');

interface Rule { id: string; when: unknown; target_codes: string[]; target_departments: string[]; then: { verdict: string } }
interface Order { id: string; department: string; drug_code: string; dose: any; payer: string; ts: string; patient_ctx: any; drug: any }

function loadJSON<T>(p: string): T { return JSON.parse(readFileSync(p, 'utf8')); }

function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx]!;
}

function summarize(arr: number[]) {
  return {
    count: arr.length,
    p50_ms: percentile(arr, 50),
    p95_ms: percentile(arr, 95),
    p99_ms: percentile(arr, 99),
    max_ms: arr.length ? Math.max(...arr) : 0,
    avg_ms: arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0,
  };
}

function buildCtx(order: Order) {
  return {
    drug: order.drug,
    dose: order.dose,
    department: { code: order.department },
    patient: order.patient_ctx,
    order: { id: order.id, payer: order.payer, ts: order.ts },
  };
}

async function main() {
  console.log('[bench/perf] loading fixtures ...');
  const rules: Rule[] = loadJSON(join(FIX, 'rules', 'rules.json'));
  const orders: Order[] = loadJSON(join(FIX, 'orders', 'orders.json'));

  // 预解析所有规则 AST
  console.log('[bench/perf] pre-parsing rules ...');
  const ruleAst = new Map<string, any>();
  for (const r of rules) {
    try { ruleAst.set(r.id, parseExpr(r.when)); }
    catch (e: any) { console.warn(`parse failed ${r.id}: ${e?.message}`); }
  }

  const registry = createBuiltinRegistry();

  // ── per-rule 200 次 ──────────────────────────────────────────────
  console.log('[bench/perf] per-rule 200 evaluations ...');
  const perRule: { rule_id: string; samples_ms: number[]; summary: ReturnType<typeof summarize> }[] = [];
  for (const r of rules) {
    const ast = ruleAst.get(r.id);
    if (!ast) continue;
    // 选第一条匹配该规则 target_codes 的 order 作 ctx（确保 evaluate 命中）
    const sampleOrder = orders.find((o) => r.target_codes.includes(o.drug_code));
    if (!sampleOrder) continue;
    const ctx = buildCtx(sampleOrder);
    const samples: number[] = [];
    // warm-up
    for (let i = 0; i < 10; i++) evaluate(ast, ctx as any, registry);
    // measure
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      evaluate(ast, ctx as any, registry);
      samples.push(performance.now() - t0);
    }
    perRule.push({ rule_id: r.id, samples_ms: samples, summary: summarize(samples) });
  }
  const overallPerRuleP95 = percentile(
    perRule.map((r) => r.summary.p95_ms),
    95,
  );

  // ── 端到端：200 orders × 全部 active candidate rules ─────────────
  console.log('[bench/perf] end-to-end 200 orders ...');
  const e2eSamples: number[] = [];
  for (let i = 0; i < 200; i++) {
    const o = orders[i]!;
    const t0 = performance.now();
    for (const r of rules) {
      if (!r.target_codes.includes(o.drug_code)) continue;
      if (!r.target_departments.includes(o.department)) continue;
      const ast = ruleAst.get(r.id);
      if (!ast) continue;
      try { evaluate(ast, buildCtx(o) as any, registry); } catch { /* skip */ }
    }
    e2eSamples.push(performance.now() - t0);
  }
  const e2e = summarize(e2eSamples);

  const PER_RULE_P95_BUDGET_MS = 5;
  const E2E_P95_BUDGET_MS = 100;
  const perRuleOk = overallPerRuleP95 < PER_RULE_P95_BUDGET_MS;
  const e2eOk = e2e.p95_ms < E2E_P95_BUDGET_MS;

  const report = {
    timestamp: new Date().toISOString(),
    per_rule: {
      rules_measured: perRule.length,
      p95_ms_overall: overallPerRuleP95,
      budget_ms: PER_RULE_P95_BUDGET_MS,
      ok: perRuleOk,
      detail: perRule.map((r) => ({
        rule_id: r.rule_id,
        p50: Number(r.summary.p50_ms.toFixed(3)),
        p95: Number(r.summary.p95_ms.toFixed(3)),
        p99: Number(r.summary.p99_ms.toFixed(3)),
        max: Number(r.summary.max_ms.toFixed(3)),
        avg: Number(r.summary.avg_ms.toFixed(3)),
      })),
    },
    end_to_end: {
      orders: 200,
      p50_ms: Number(e2e.p50_ms.toFixed(2)),
      p95_ms: Number(e2e.p95_ms.toFixed(2)),
      p99_ms: Number(e2e.p99_ms.toFixed(2)),
      max_ms: Number(e2e.max_ms.toFixed(2)),
      avg_ms: Number(e2e.avg_ms.toFixed(2)),
      budget_ms: E2E_P95_BUDGET_MS,
      ok: e2eOk,
    },
    assertion: {
      per_rule_p95_ok: perRuleOk,
      e2e_p95_ok: e2eOk,
      overall_ok: perRuleOk && e2eOk,
    },
  };

  writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`[bench/perf] perf-report written to ${OUT}`);
  console.log(`[bench/perf] per-rule p95 overall: ${overallPerRuleP95.toFixed(3)}ms (budget ${PER_RULE_P95_BUDGET_MS}ms) → ${perRuleOk ? 'OK' : 'FAIL'}`);
  console.log(`[bench/perf] end-to-end p95:       ${e2e.p95_ms.toFixed(2)}ms (budget ${E2E_P95_BUDGET_MS}ms) → ${e2eOk ? 'OK' : 'FAIL'}`);

  if (!perRuleOk || !e2eOk) {
    console.error('[bench/perf] FAIL: p95 exceeds budget');
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => { console.error('[bench/perf] fatal:', e); process.exit(2); });