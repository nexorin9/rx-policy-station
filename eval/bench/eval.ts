#!/usr/bin/env -S node --experimental-strip-types
/**
 * rx-policy-station · eval/bench/eval.ts
 *
 * 端到端 benchmark：
 *   - 加载 fixtures（rules.json + orders.json + ground_truth.csv）
 *   - 对每条医嘱 × 每条规则评估：
 *     a) 本系统（@rxps/shared：parseExpr + evaluate）
 *     b) baseline SQL（PGlite + rxps_baseline_eval 函数）
 *   - 与 ground_truth 比对：TP / FP / FN / TN / precision / recall / FPR
 *   - 输出 eval/bench/report.json
 *   - 断言本系统 recall / precision ≥ baseline（±5% 容忍）
 *
 * 设计：
 *   - positive = verdict != 'pass'（block / warn / info 均算阳性预测）
 *   - verdict 优先级：block > warn > info（一旦命中即覆盖）
 *   - 不接外部 API；完全本地确定性评估
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  parseExpr,
  evaluate,
  createBuiltinRegistry,
  EvalError,
} from '@rxps/shared';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'fixtures');
const OUT = join(HERE, 'report.json');
const VERDICT_PRIORITY: Record<string, number> = { block: 4, warn: 3, info: 2, pass: 1 };

// ─── types ─────────────────────────────────────────────────────────
interface Rule {
  id: string;
  name: string;
  category: string;
  severity: string;
  when: unknown;
  then: { verdict: string; message_template: string };
  target_codes: string[];
  target_departments: string[];
}
interface Order {
  id: string;
  patient_hash: string;
  department: string;
  drug_code: string;
  dose: { value: number; unit: string; per: string };
  payer: string;
  ts: string;
  patient_ctx: any;
  drug: any;
}
interface GroundTruthRow {
  order_id: string;
  drug_code: string;
  department: string;
  expected_verdict: string;
  expected_rule_id: string;
}
interface EvalMetrics {
  total: number;
  tp: number; fp: number; fn: number; tn: number;
  precision: number; recall: number; fpr: number; f1: number;
  accuracy: number;
  breakdown: { block: number; warn: number; info: number; pass: number };
}

// ─── helpers ───────────────────────────────────────────────────────
function loadJSON<T>(p: string): T { return JSON.parse(readFileSync(p, 'utf8')); }
function loadGroundTruth(p: string): Map<string, GroundTruthRow> {
  const lines = readFileSync(p, 'utf8').trim().split('\n');
  const header = lines[0]!.split(',');
  const out = new Map<string, GroundTruthRow>();
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split(',');
    const row: GroundTruthRow = {
      order_id: cells[0]!,
      drug_code: cells[1]!,
      department: cells[2]!,
      expected_verdict: cells[3]!,
      expected_rule_id: cells[4] ?? '',
    };
    out.set(row.order_id, row);
  }
  // sanity header check
  if (header[0] !== 'order_id') throw new Error(`bad ground_truth header: ${header.join(',')}`);
  return out;
}
function isPositive(v: string): boolean { return v !== 'pass'; }
function computeMetrics(predictions: Map<string, string>, gt: Map<string, GroundTruthRow>): EvalMetrics {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const bd = { block: 0, warn: 0, info: 0, pass: 0 };
  for (const [orderId, expected] of gt) {
    const pred = predictions.get(orderId) ?? 'pass';
    bd[pred as keyof typeof bd]++;
    const expPos = isPositive(expected.expected_verdict);
    const prdPos = isPositive(pred);
    if (expPos && prdPos) tp++;
    else if (!expPos && prdPos) fp++;
    else if (expPos && !prdPos) fn++;
    else tn++;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const fpr = fp + tn === 0 ? 0 : fp / (fp + tn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const accuracy = (tp + tn) / gt.size;
  return { total: gt.size, tp, fp, fn, tn, precision, recall, fpr, f1, accuracy, breakdown: bd };
}

// ─── 本系统 evaluator ──────────────────────────────────────────────
function buildCtx(order: Order) {
  return {
    drug: order.drug,
    dose: order.dose,
    department: { code: order.department },
    patient: order.patient_ctx,
    order: { id: order.id, payer: order.payer, ts: order.ts },
  };
}
function evalOrderSystem(order: Order, rules: Rule[], ruleAst: Map<string, any>, registry: ReturnType<typeof createBuiltinRegistry>): { verdict: string; rule_id: string | null } {
  let bestVerdict = 'pass';
  let bestRule: string | null = null;
  // drug-targeted candidate rules
  const candidates = rules.filter((r) => r.target_codes.includes(order.drug_code));
  for (const r of candidates) {
    if (!r.target_departments.includes(order.department)) continue;
    const ast = ruleAst.get(r.id);
    if (!ast) continue;
    try {
      const result = evaluate(ast, buildCtx(order) as any, registry);
      if (result === true || (typeof result === 'number' && result !== 0)) {
        if (VERDICT_PRIORITY[r.then.verdict] > VERDICT_PRIORITY[bestVerdict]!) {
          bestVerdict = r.then.verdict;
          bestRule = r.id;
        }
      }
    } catch (e) {
      // 评估失败（缺字段等）→ 视为不命中
      if (e instanceof EvalError) continue;
      throw e;
    }
  }
  return { verdict: bestVerdict, rule_id: bestRule };
}

// ─── baseline evaluator (PGlite + rxps_baseline_eval) ───────────────
async function evalOrderBaseline(db: PGlite, order: Order): Promise<{ verdict: string; rule_id: string | null }> {
  const p = order.patient_ctx;
  const sql = `
    SELECT verdict, rule_id FROM rxps_baseline_eval(
      $1::TEXT, $2::TEXT, $3::INT, $4::TEXT, $5::TEXT, $6::BOOLEAN, $7::INT
    )
  `;
  const res = await db.query(sql, [
    order.drug_code,
    order.department,
    p.age ?? 0,
    p.renal_function ?? 'normal',
    p.hepatic_function ?? 'A',
    p.pregnancy === true,
    p.trimester ?? 0,
  ]);
  const row = (res.rows[0] ?? { verdict: 'pass', rule_id: null }) as { verdict: string; rule_id: string | null };
  return { verdict: row.verdict ?? 'pass', rule_id: row.rule_id ?? null };
}

// ─── main ──────────────────────────────────────────────────────────
async function main() {
  console.log('[bench/eval] loading fixtures ...');
  const rules: Rule[] = loadJSON(join(FIX, 'rules', 'rules.json'));
  const orders: Order[] = loadJSON(join(FIX, 'orders', 'orders.json'));
  const gt = loadGroundTruth(join(FIX, 'orders', 'ground_truth.csv'));

  console.log(`[bench/eval] rules=${rules.length} orders=${orders.length} gt=${gt.size}`);

  // 预解析所有规则 AST（性能预算要求 evaluate < 5ms；解析可缓存）
  const ruleAst = new Map<string, any>();
  let parseFailures = 0;
  for (const r of rules) {
    try {
      ruleAst.set(r.id, parseExpr(r.when));
    } catch (e: any) {
      parseFailures++;
      console.warn(`[bench/eval] parse failed for ${r.id}: ${e?.message ?? e}`);
    }
  }
  if (parseFailures > 0) {
    console.warn(`[bench/eval] ${parseFailures} rules failed to parse — skipped`);
  }

  const registry = createBuiltinRegistry();

  // 本系统评估
  console.log('[bench/eval] evaluating via @rxps/shared ...');
  const systemPreds = new Map<string, string>();
  const t0 = Date.now();
  for (const o of orders) {
    const r = evalOrderSystem(o, rules, ruleAst, registry);
    systemPreds.set(o.id, r.verdict);
  }
  const tSystem = Date.now() - t0;
  console.log(`[bench/eval] system eval done in ${tSystem}ms`);

  // baseline 评估
  console.log('[bench/eval] starting PGlite for baseline ...');
  const db = await PGlite.create();
  const baselineSql = readFileSync(join(HERE, 'baseline.sql'), 'utf8');
  await db.exec(baselineSql);
  console.log('[bench/eval] baseline function registered');

  const baselinePreds = new Map<string, string>();
  const tB0 = Date.now();
  for (const o of orders) {
    const r = await evalOrderBaseline(db, o);
    baselinePreds.set(o.id, r.verdict);
  }
  const tBaseline = Date.now() - tB0;
  console.log(`[bench/eval] baseline eval done in ${tBaseline}ms`);
  await db.close();

  // 计算指标
  const sysMetrics = computeMetrics(systemPreds, gt);
  const baseMetrics = computeMetrics(baselinePreds, gt);

  // 断言：本系统 recall / precision ≥ baseline（±5% 容忍）
  const tolerance = 0.05;
  const recallDelta = sysMetrics.recall - baseMetrics.recall;
  const precisionDelta = sysMetrics.precision - baseMetrics.precision;
  const recallOk = recallDelta >= -tolerance;
  const precisionOk = precisionDelta >= -tolerance;
  const summary: any = {
    timestamp: new Date().toISOString(),
    fixture_summary: {
      drugs: loadJSON(join(FIX, 'drugs.json')).length,
      departments: loadJSON(join(FIX, 'departments.json')).length,
      rules: rules.length,
      orders: orders.length,
    },
    system: {
      label: 'rx-policy-station (shared evaluate)',
      timing_ms: tSystem,
      ...sysMetrics,
    },
    baseline: {
      label: 'SQL trigger baseline (PGlite CASE WHEN)',
      timing_ms: tBaseline,
      ...baseMetrics,
    },
    delta_vs_baseline: {
      recall: recallDelta,
      precision: precisionDelta,
    },
    assertion: {
      tolerance,
      recall_ok: recallOk,
      precision_ok: precisionOk,
      overall_ok: recallOk && precisionOk,
    },
  };

  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`[bench/eval] report written to ${OUT}`);
  console.log(`[bench/eval] system:    precision=${sysMetrics.precision.toFixed(3)} recall=${sysMetrics.recall.toFixed(3)}`);
  console.log(`[bench/eval] baseline:  precision=${baseMetrics.precision.toFixed(3)} recall=${baseMetrics.recall.toFixed(3)}`);
  console.log(`[bench/eval] delta:     precision=${precisionDelta.toFixed(3)} recall=${recallDelta.toFixed(3)}`);
  console.log(`[bench/eval] assertion: recall_ok=${recallOk} precision_ok=${precisionOk}`);

  if (!recallOk || !precisionOk) {
    console.error('[bench/eval] FAIL: system below baseline by more than 5%');
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('[bench/eval] fatal:', e);
  process.exit(2);
});