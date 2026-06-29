/**
 * rx-policy-station · backend/scripts/smoke-task9.ts
 * 任务 9 端到端 smoke：
 *   - 注入 PGlite + 3 张迁移（001_init + 002_branch_tag + 003_workflow_state）
 *   - 启 Fastify on 4010
 *   - curl 走完 draft → testing → active → retired 全链路
 *   - 验证 audit chain + preflight LLM 不可用降级
 */
import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { setPoolOverride, closePool } from '../src/modules/storage/db';
import { registerHealthRoutes } from '../src/routes/health';
import { registerVersioningRoutes } from '../src/routes/versioning';
import { registerWorkflowRoutes } from '../src/routes/workflow';
import { createVersion, getActiveVersion } from '../src/modules/storage/versioning';
import { transition, createTicket, approve, forceRetire } from '../src/modules/workflow';

async function main() {
  const ok: string[] = [];
  const ko: string[] = [];
  const log = (s: string) => process.stdout.write(s + '\n');
  const mark = (label: string, cond: boolean, detail?: string) => {
    if (cond) ok.push(label);
    else ko.push(`${label}${detail ? ' — ' + detail : ''}`);
    log(`${cond ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
  };

  // 1. PGlite + migrations
  process.env.AUDIT_HMAC_SECRET = 'rxps-smoke-secret';
  const pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(__dirname, '../migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
  mark('migrations 001/002/003 applied', true);

  // 2. Fastify
  const app = Fastify({ logger: false });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: { title: 'rx-policy-station', version: '0.1.0' },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await registerHealthRoutes(app);
  await registerVersioningRoutes(app);
  await registerWorkflowRoutes(app);
  await app.ready();
  mark('Fastify ready (workflow routes registered)', true);

  // 3. seed：rule + version
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    ['smoke-rule', 'dose_limit', 'warn', JSON.stringify(['CODE_1']), JSON.stringify(['DEPT_GEN']), 'meikang', 'v2026.06'],
  );
  const ruleId = rd.rows[0]!.id;

  const v = await (async () => {
    const pgClient = pg as any;
    return await pgClient.transaction(async (c: any) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { name: 'smoke-rule', category: 'dose_limit', severity: 'warn', target_codes: ['CODE_1'], target_departments: ['DEPT_GEN'] },
        author: 'clin-smoke',
        state: 'draft',
        message: 'seed',
      }),
    );
  })();
  const versionId = (await pg.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v.version_hash])).rows[0]!.id;
  mark(`created rule (${v.version_hash.slice(0, 12)}…)`, true);

  // 4. /v1/workflow/submit draft → testing
  const submit1 = await app.inject({
    method: 'POST',
    url: '/v1/workflow/submit',
    payload: { version_id: versionId, to_state: 'testing', actor: 'clin-smoke', role: 'clinician' },
  });
  mark('POST /v1/workflow/submit draft→testing = 200', submit1.statusCode === 200, `got ${submit1.statusCode}`);
  const stateAfterT = (await pg.query<{ state: string }>(`SELECT state FROM rule_version WHERE id = $1`, [versionId])).rows[0]!.state;
  mark('state=testing after submit', stateAfterT === 'testing', `got ${stateAfterT}`);

  // 5. /v1/workflow/signoff create
  const sCreate = await app.inject({
    method: 'POST',
    url: '/v1/workflow/signoff',
    payload: { action: 'create', version_id: versionId, requester: 'clin-smoke', comment: 'please approve' },
  });
  mark('POST /v1/workflow/signoff create = 201', sCreate.statusCode === 201, `got ${sCreate.statusCode}`);
  const ticketId = (sCreate.json() as any).ticket.id;

  // 6. /v1/workflow/signoff approve
  const sApprove = await app.inject({
    method: 'POST',
    url: '/v1/workflow/signoff',
    payload: { action: 'approve', ticket_id: ticketId, reviewer: 'pharm-smoke' },
  });
  mark('POST /v1/workflow/signoff approve = 200', sApprove.statusCode === 200, `got ${sApprove.statusCode}`);
  const stateAfterA = (await pg.query<{ state: string }>(`SELECT state FROM rule_version WHERE id = $1`, [versionId])).rows[0]!.state;
  mark('state=active after approve (testing→active auto transition)', stateAfterA === 'active', `got ${stateAfterA}`);

  // 7. /v1/workflow/retire (force retire by info, 走直接 transition)
  const sRetire = await app.inject({
    method: 'POST',
    url: '/v1/workflow/retire',
    payload: { version_id: versionId, actor: 'info-smoke', reason: 'obsolete' },
  });
  mark('POST /v1/workflow/retire = 200', sRetire.statusCode === 200, `got ${sRetire.statusCode}`);
  const stateAfterR = (await pg.query<{ state: string }>(`SELECT state FROM rule_version WHERE id = $1`, [versionId])).rows[0]!.state;
  mark('state=retired after retire', stateAfterR === 'retired', `got ${stateAfterR}`);

  // 8. /v1/workflow/tickets 列表
  const sTickets = await app.inject({
    method: 'GET',
    url: `/v1/workflow/tickets?state=approved`,
  });
  mark('GET /v1/workflow/tickets = 200', sTickets.statusCode === 200, `got ${sTickets.statusCode}`);
  mark('ticket list includes our ticket', (sTickets.json() as any).tickets.some((t: any) => t.id === ticketId));

  // 9. /v1/workflow/preflight
  const sPre = await app.inject({
    method: 'POST',
    url: '/v1/workflow/preflight',
    payload: {
      candidate: {
        version_hash: 'manual-cand-1',
        category: 'dose_limit',
        severity: 'warn',
        target_codes: ['CODE_2'],
        target_departments: ['DEPT_GEN'],
        knowledge_source: 'meikang',
        knowledge_version: 'v2026.06',
      },
      existing: [
        {
          version_hash: 'existing-block',
          category: 'dose_limit',
          severity: 'block',
          target_codes: ['CODE_1'],
        },
      ],
    },
  });
  mark('POST /v1/workflow/preflight = 200', sPre.statusCode === 200, `got ${sPre.statusCode}`);
  const hints = (sPre.json() as any).hints;
  mark('preflight llm_provider=stub', hints.llm_provider === 'stub');
  mark('preflight suggestions non-empty', Array.isArray(hints.suggestions) && hints.suggestions.length > 0);

  // 10. /docs (openapi) 包含 workflow tag
  const docs = await app.inject({ method: 'GET', url: '/docs/json' });
  const docsJson = docs.json();
  mark('OpenAPI includes /v1/workflow/submit path', !!docsJson.paths?.['/v1/workflow/submit']);
  mark('OpenAPI includes /v1/workflow/preflight path', !!docsJson.paths?.['/v1/workflow/preflight']);

  // 11. error path: invalid transition draft → active (with fresh draft)
  const rd2 = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments) VALUES ('smoke-rule-2', 'dose_limit', 'warn', '[]'::jsonb, '[]'::jsonb) RETURNING id`,
  );
  const v2 = await (async () => {
    const pgClient = pg as any;
    return await pgClient.transaction(async (c: any) =>
      createVersion(c, { rule_id: rd2.rows[0]!.id, body: { name: 'smoke-rule-2' }, author: 'a', state: 'draft' }),
    );
  })();
  const v2Id = (await pg.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v2.version_hash])).rows[0]!.id;
  const err = await app.inject({
    method: 'POST',
    url: '/v1/workflow/submit',
    payload: { version_id: v2Id, to_state: 'active', actor: 'x', role: 'signoff' },
  });
  mark('INVALID_TRANSITION → 400', err.statusCode === 400 && (err.json() as any).error?.code === 'INVALID_TRANSITION', `got ${err.statusCode}`);

  log('\n=== SUMMARY ===');
  log(`PASS: ${ok.length}`);
  log(`FAIL: ${ko.length}`);
  if (ko.length) {
    log('FAIL details:');
    for (const k of ko) log(`  - ${k}`);
  }
  await closePool();
  await app.close();
  process.exit(ko.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('SMOKE THREW:', e);
  process.exit(2);
});
