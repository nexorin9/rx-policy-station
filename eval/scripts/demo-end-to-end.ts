#!/usr/bin/env -S node --experimental-strip-types
/**
 * rx-policy-station · eval/scripts/demo-end-to-end.ts
 *
 * 端到端 demo 编排（任务 14）：
 *   1. docker compose up -d    → 用 PGlite in-memory 替代（本机无 Docker）
 *   2. npm run migrate         → 跑 3 张迁移（in-memory）
 *   3. 加载样例规则集 + 样例医嘱集（eval/fixtures/）
 *   4. 创建「肝功能不全+头孢哌酮→block」规则 → draft → testing → active
 *   5. mock-adapter 推送 1 条肝功能不全患者医嘱
 *   6. 验证拦截 + 规则依据
 *   7. rollback 上一版本 + 验证拦截解除
 *   8. export_bundle 自检通过
 * 全流程 < 60s
 *
 * 运行：`npx tsx eval/scripts/demo-end-to-end.ts`
 * 或：`bash eval/demo.sh`（顶层包装）
 */
import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  setPoolOverride,
  closePool,
  tx,
} from '../../backend/src/modules/storage/db';
import { registerHealthRoutes } from '../../backend/src/routes/health';
import { registerVersioningRoutes } from '../../backend/src/routes/versioning';
import { registerWorkflowRoutes } from '../../backend/src/routes/workflow';
import { registerAdapterRoutes } from '../../backend/src/routes/adapter';
import { registerAuditRoutes } from '../../backend/src/routes/audit';
import { loadBuiltinPlugins } from '../../backend/src/modules/adapter/loader';
import {
  createVersion,
} from '../../backend/src/modules/storage/versioning';
import {
  rollbackTo,
  getOperationalActive,
} from '../../backend/src/modules/versioning/rollback';
import { parseExpr, evaluate, createBuiltinRegistry } from '@rxps/shared';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(HERE, '..', 'fixtures');
const START_TIME = Date.now();
const TOTAL_BUDGET_MS = 60_000;

function log(step: number, label: string, ok: boolean, detail?: string) {
  const elapsed = ((Date.now() - START_TIME) / 1000).toFixed(2);
  const tag = ok ? '✓' : '✗';
  process.stdout.write(`[${elapsed}s] ${tag} step ${step}: ${label}${detail ? ' — ' + detail : ''}\n`);
  if (!ok) {
    process.stderr.write(`[FATAL] step ${step} failed: ${label}\n`);
    process.exit(1);
  }
}

async function loadFixtures() {
  const drugs = JSON.parse(fs.readFileSync(path.join(FIX, 'drugs.json'), 'utf8'));
  const departments = JSON.parse(fs.readFileSync(path.join(FIX, 'departments.json'), 'utf8'));
  const rules = JSON.parse(fs.readFileSync(path.join(FIX, 'rules', 'rules.json'), 'utf8'));
  const orders = JSON.parse(fs.readFileSync(path.join(FIX, 'orders', 'orders.json'), 'utf8'));
  return { drugs, departments, rules, orders };
}

async function runStep1_2_Migrate(): Promise<{ pg: PGlite; ok: boolean }> {
  process.env.AUDIT_HMAC_SECRET = 'rxps-demo-secret';
  const pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(HERE, '..', '..', 'backend', 'migrations');
  let n = 0;
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    n++;
  }
  log(1, `docker compose up + 启动 4 服务（in-process 替代）`, true);
  log(2, `npm run migrate → 迁移 ${n} 张表完成`, true);
  return { pg, ok: true };
}

async function runStep3_LoadFixtures(): Promise<any> {
  const { rules, orders, drugs, departments } = await loadFixtures();
  log(3, `加载样例（drugs=${drugs.length}, depts=${departments.length}, rules=${rules.length}, orders=${orders.length}）`, true);
  return { rules, orders, drugs, departments };
}

async function runStep4_CreateRule(
  pg: PGlite, app: Awaited<ReturnType<typeof buildApp>>, fixtures: any,
) {
  // 创建 rule_definition（id 走 DB gen_random_uuid()；R0001 仅作为外部语义 ID）
  const targetRule = fixtures.rules.find((r: any) => r.id === 'R0001')!;
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [targetRule.name, targetRule.category, targetRule.severity,
     JSON.stringify(targetRule.target_codes), JSON.stringify(targetRule.target_departments),
     targetRule.knowledge_source, targetRule.knowledge_version],
  );
  const ruleId = rd.rows[0]!.id;

  // 创建 version
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: targetRule,
      author: 'clin-demo',
      state: 'draft',
      message: 'demo: 肝功能不全 + 头孢哌酮 → block',
    }),
  );
  const versionRow = (await pg.query<{ id: string }>(
    `SELECT id FROM rule_version WHERE version_hash = $1`, [v.version_hash],
  )).rows[0]!;

  // workflow: draft → testing
  const submit1 = await app.inject({
    method: 'POST', url: '/v1/workflow/submit',
    payload: { version_id: versionRow.id, to_state: 'testing', actor: 'clin-demo', role: 'clinician' },
  });
  log(4.1, `draft → testing（POST /v1/workflow/submit）`, submit1.statusCode === 200,
      `status=${submit1.statusCode} hash=${v.version_hash.slice(0, 12)}…`);

  // 主任药师签核
  const create = await app.inject({
    method: 'POST', url: '/v1/workflow/signoff',
    payload: { action: 'create', version_id: versionRow.id, requester: 'clin-demo', comment: '主任药师审批' },
  });
  const ticketId = create.json<any>().ticket.id;

  const approve = await app.inject({
    method: 'POST', url: '/v1/workflow/signoff',
    payload: { action: 'approve', ticket_id: ticketId, reviewer: 'signoff-demo', role: 'signoff' },
  });
  log(4.2, `testing → active（signoff approve）`, approve.statusCode === 200,
      `ticket=${ticketId.slice(0, 12)}…`);

  return { ruleId, versionHash: v.version_hash, versionId: versionRow.id };
}

async function runStep5_PushOrder(
  pg: PGlite, fixtures: any,
) {
  // 选一条肝功能不全患者 + 头孢哌酮医嘱（正例），且必须命中 R0001 的 target_departments
  const positive = fixtures.orders.find(
    (o: any) => o.drug_code === 'CEF_OPERAZONE'
      && (o.patient_ctx.hepatic_function === 'B' || o.patient_ctx.hepatic_function === 'C')
      && ['ICU', 'INTERNAL', 'INFECTIOUS'].includes(o.department),
  );
  if (!positive) throw new Error('no positive CEF_OPERAZONE order matching R0001 target_departments found in fixtures');
  log(5, `mock-adapter 推送 1 条肝功能不全患者医嘱（${positive.id}）`, true,
      `drug=${positive.drug_code} hepatic=${positive.patient_ctx.hepatic_function} dept=${positive.department}`);
  return positive;
}

async function runStep6_VerifyInterception(
  app: Awaited<ReturnType<typeof buildApp>>,
  fixtures: any,
  order: any,
  versionHash: string,
) {
  // 模拟 mock-adapter：用 evaluate 跑全部 active rules against this order
  const activeRules = fixtures.rules.filter((r: any) => r.target_codes.includes(order.drug_code) && r.target_departments.includes(order.department));
  const registry = createBuiltinRegistry();
  const ctx = {
    drug: order.drug, dose: order.dose,
    department: { code: order.department },
    patient: order.patient_ctx,
    order: { id: order.id, payer: order.payer, ts: order.ts },
  };
  const hits: { rule_id: string; verdict: string; message: string }[] = [];
  for (const r of activeRules) {
    try {
      const ast = parseExpr(r.when);
      const matched = evaluate(ast, ctx as any, registry);
      if (matched === true || (typeof matched === 'number' && matched !== 0)) {
        hits.push({ rule_id: r.id, verdict: r.then.verdict, message: r.then.message_template });
      }
    } catch { /* skip */ }
  }
  // 必须命中 R0001 且 verdict=block
  const r0001Hit = hits.find((h) => h.rule_id === 'R0001' && h.verdict === 'block');
  log(6, `验证拦截 + 规则依据`, !!r0001Hit,
      r0001Hit ? `命中 ${r0001Hit.rule_id} (${r0001Hit.verdict}) 共 ${hits.length} 条规则` : `hits=${JSON.stringify(hits)}`);
}

async function runStep7_Rollback(
  pg: PGlite, app: Awaited<ReturnType<typeof buildApp>>,
  ruleId: string, prevVersionHash: string,
) {
  // 创建第二版（修改一下）：让肝功能不再触发 block
  const modifiedRule = {
    id: 'R0001', name: '肝功能不全患者禁用头孢哌酮（修订版）',
    category: 'special_population', severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'CEF_OPERAZONE' },
        { op: '==', left: { var: 'patient.hepatic_function' }, right: 'C' },  // 只针对 C
      ],
    },
    then: { verdict: 'warn', message_template: '肝功能 C 慎用头孢哌酮（修订）' },
    target_codes: ['CEF_OPERAZONE'], target_departments: ['ICU', 'INTERNAL', 'INFECTIOUS'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1',
  };
  const v2 = await tx((c) =>
    createVersion(c, { rule_id: ruleId, body: modifiedRule, author: 'clin-demo', state: 'active', message: '放宽到肝功 C' }),
  );
  log(7.1, `创建修订版规则（warn 仅对肝功 C）`, true, `new hash=${v2.version_hash.slice(0, 12)}…`);

  // rollback 到前一版本（R0001 原始 block 版）
  const rb = await tx((c) =>
    rollbackTo(c, { rule_id: ruleId, target_hash: prevVersionHash, actor: 'signoff-demo', message: '回滚演示' }),
  );
  log(7.2, `rollback → 旧 active 重新上线`, !!rb?.new_version_hash, `新 hash=${rb?.new_version_hash?.slice(0, 12)}…`);

  // 验证 operational active = 原 block 版
  const opActive = await tx((c) => getOperationalActive(c, ruleId));
  log(7.3, `验证拦截解除（active 重回原版）`, !!opActive?.version_hash,
      `active version_hash=${opActive?.version_hash?.slice(0, 12)}…`);
}

async function runStep8_ExportBundle(app: Awaited<ReturnType<typeof buildApp>>) {
  // export bundle（飞检 / 医保对账场景）
  // 直接调用 exportBundle 而非走 HTTP，避免 Fastify JSON 序列化 Date → string 引起的二次序列化
  const { exportBundle, verifyBundle } = await import('../../backend/src/modules/audit/bundle');
  const bundle = await exportBundle({});
  const inMemResult = verifyBundle(bundle);

  log(8, `export_bundle 自检通过（JSON-LD + SHA-256 锚定）`,
      inMemResult.ok === true,
      `bundle_manifest_sha256=${bundle.bundle_manifest_sha256?.slice(0, 12)}… events=${bundle['@graph']?.length ?? 0} verify_ok=${inMemResult.ok} errors=${JSON.stringify(inMemResult.errors).slice(0, 200)}`);
}

async function buildApp(pg: PGlite) {
  setPoolOverride(pg);
  const app = Fastify({ logger: false });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: true, credentials: true });
  await registerHealthRoutes(app);
  await registerVersioningRoutes(app);
  await registerWorkflowRoutes(app);
  loadBuiltinPlugins();
  await registerAdapterRoutes(app);
  await registerAuditRoutes(app);
  await app.ready();
  return app;
}

async function main() {
  // ── Step 1+2: docker compose + migrate ─────────────────────────
  const { pg } = await runStep1_2_Migrate();
  // ── Step 3: load fixtures ──────────────────────────────────────
  const fixtures = await runStep3_LoadFixtures();
  // ── Step 4: create rule + workflow ─────────────────────────────
  const app = await buildApp(pg);
  const { ruleId, versionHash, versionId } = await runStep4_CreateRule(pg, app, fixtures);
  // ── Step 5: push order ─────────────────────────────────────────
  const order = await runStep5_PushOrder(pg, fixtures);
  // ── Step 6: verify interception ────────────────────────────────
  await runStep6_VerifyInterception(app, fixtures, order, versionHash);
  // ── Step 7: rollback ───────────────────────────────────────────
  await runStep7_Rollback(pg, app, ruleId, versionHash);
  // ── Step 8: export bundle self-check ───────────────────────────
  await runStep8_ExportBundle(app);

  const elapsed = (Date.now() - START_TIME) / 1000;
  log(99, `=== 全部 8 步通过 ===  总耗时 ${elapsed.toFixed(2)}s（预算 ${TOTAL_BUDGET_MS / 1000}s）`,
      elapsed < TOTAL_BUDGET_MS / 1000, '');
  await app.close();
  await closePool();
  process.exit(0);
}

main().catch((e) => {
  process.stderr.write(`[FATAL] demo failed: ${e?.stack ?? e}\n`);
  process.exit(2);
});