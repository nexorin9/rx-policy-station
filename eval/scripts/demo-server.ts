#!/usr/bin/env -S node --experimental-strip-types
/**
 * rx-policy-station · eval/scripts/demo-server.ts
 *
 * 任务 40 · demo 用 Fastify 后台服务（带 PGlite in-memory）
 *
 * 用法：
 *   npx tsx eval/scripts/demo-server.ts &
 *   - 后台启动监听 BACKEND_PORT (默认 4010)
 *   - PGlite in-memory 数据库，跑迁移
 *   - 注册 health / versioning / workflow / adapter / audit / dsl / knowledge 路由
 *   - 额外注册 /v1/__demo/* 端点（仅 demo 用）:
 *       POST /v1/__demo/seed-rule    { rule_json }  → { rule_id, version_id, version_hash }
 *       POST /v1/__demo/eval-order   { rule_id, order } → { verdict, hits }
 *
 * 设计：
 *   - 与 backend/src/server.ts 等价的路由集
 *   - 全 in-memory，进程退出后数据丢失（仅供 demo）
 *   - mock-adapter 由 eval/demo.sh 用独立进程启动（避免端口/进程管理复杂）
 */
import 'dotenv/config';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.AUDIT_HMAC_SECRET = process.env.AUDIT_HMAC_SECRET ?? 'rxps-demo-secret';
process.env.LLM_PROVIDER = process.env.LLM_PROVIDER ?? 'stub';
process.env.ADAPTER_TOKEN = process.env.ADAPTER_TOKEN ?? 'stub';
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'warn';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..', '..');
const BACKEND_PORT = Number(process.env.BACKEND_PORT ?? 4010);

async function main() {
  // ── 1) 启动 PGlite in-memory ───────────────────────────────
  const pg = new PGlite();
  process.stdout.write(`[demo-server] PGlite in-memory ready\n`);

  // ── 2) 注入 pool override + 跑迁移 ─────────────────────────
  const { setPoolOverride, tx, withClient } = await import('../../backend/src/modules/storage/db');
  setPoolOverride(pg);
  const migrationsDir = path.join(PROJECT_ROOT, 'backend', 'migrations');
  let migrationCount = 0;
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    migrationCount++;
  }
  process.stdout.write(`[demo-server] applied ${migrationCount} migrations\n`);

  // ── 3) 启动 Fastify 后端（复用 buildServer） ──────────────
  const { buildServer } = await import('../../backend/src/server');
  const app = await buildServer();

  // ── 3.5) 注册 demo-only 路由（seed rule + eval order） ─────
  app.post('/v1/__demo/seed-rule', async (req, reply) => {
    const body = req.body as {
      rule_json: {
        id?: string;
        name: string;
        category: string;
        severity: string;
        when: unknown;
        then: { verdict: string; message_template: string };
        target_codes: string[];
        target_departments: string[];
        knowledge_source?: string;
        knowledge_version?: string;
        effective_from?: string;
        effective_to?: string;
        requires_signoff?: boolean;
      };
      author?: string;
      message?: string;
      state?: 'draft' | 'testing' | 'active';
    };
    const { rule_json, author = 'demo-clinician', message = 'demo: seed rule', state = 'draft' } = body;
    if (!rule_json?.name || !rule_json?.when) {
      return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: 'rule_json with name+when required' } });
    }
    try {
      const { createVersion } = await import('../../backend/src/modules/storage/versioning');
      const inserted = await withClient(async (c) => {
        const r = await c.query<{ id: string }>(
          `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version, requires_signoff)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8) RETURNING id`,
          [
            rule_json.name,
            rule_json.category,
            rule_json.severity,
            JSON.stringify(rule_json.target_codes ?? []),
            JSON.stringify(rule_json.target_departments ?? []),
            rule_json.knowledge_source ?? 'meikang',
            rule_json.knowledge_version ?? 'v3.2.1',
            rule_json.requires_signoff ?? true,
          ],
        );
        return r.rows[0]!.id;
      });
      const ver = await tx((c) =>
        createVersion(c, {
          rule_id: inserted,
          body: rule_json as unknown as Record<string, unknown>,
          author,
          state,
          message,
        }),
      );
      const vr = await withClient((c) =>
        c.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [ver.version_hash]),
      );
      return reply.send({
        rule_id: inserted,
        version_id: vr.rows[0]?.id,
        version_hash: ver.version_hash,
        state,
      });
    } catch (e) {
      return reply.status(500).send({ error: { code: 'SEED_FAILED', message: String((e as Error).message) } });
    }
  });

  app.post('/v1/__demo/eval-order', async (req, reply) => {
    const body = req.body as { order: unknown };
    if (!body?.order) {
      return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: 'order required' } });
    }
    try {
      const { parseExpr, evaluate, createBuiltinRegistry } = await import('@rxps/shared');
      const { withClient } = await import('../../backend/src/modules/storage/db');
      const registry = createBuiltinRegistry();
      // 拉取所有 active 规则集
      const rows = await withClient(async (c) => {
        const r = await c.query<{ body: unknown; rule_id: string; version_hash: string }>(
          `SELECT body, rule_id, version_hash
             FROM rule_version
            WHERE state = 'active'`,
        );
        return r.rows;
      });
      const order = body.order as Record<string, any>;
      const ctx = {
        drug: order.drug,
        dose: order.dose,
        department: { code: order.department },
        patient: order.patient_ctx,
        order: { id: order.id, payer: order.payer, ts: order.ts },
      };
      const hits: { rule_id: string; verdict: string; message: string; version_hash: string }[] = [];
      for (const row of rows) {
        const ruleBody = row.body as any;
        try {
          const ast = parseExpr(ruleBody.when);
          const matched = evaluate(ast, ctx as any, registry);
          if (matched === true || (typeof matched === 'number' && matched !== 0)) {
            hits.push({
              rule_id: ruleBody.id ?? row.rule_id,
              verdict: ruleBody.then?.verdict ?? 'pass',
              message: ruleBody.then?.message_template ?? '',
              version_hash: row.version_hash,
            });
          }
        } catch {
          /* skip malformed rule */
        }
      }
      // 取最高严重程度作为最终 verdict
      const PRIORITY: Record<string, number> = { block: 4, warn: 3, info: 2, pass: 1 };
      const verdict = hits.length === 0 ? 'pass' : hits.reduce((acc, h) => (PRIORITY[h.verdict] > PRIORITY[acc] ? h.verdict : acc), 'pass');
      return reply.send({ verdict, hits });
    } catch (e) {
      return reply.status(500).send({ error: { code: 'EVAL_FAILED', message: String((e as Error).message) } });
    }
  });

  await app.listen({ port: BACKEND_PORT, host: '0.0.0.0' });
  process.stdout.write(`[demo-server] backend listening on :${BACKEND_PORT}\n`);

  // ── 4) 优雅关闭 ─────────────────────────────────────────
  const shutdown = async (sig: string) => {
    process.stdout.write(`[demo-server] received ${sig}, shutting down…\n`);
    try {
      await app.close();
    } catch (e) {
      process.stderr.write(`[demo-server] shutdown error: ${e}\n`);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.stdout.write(`[demo-server] ready: backend=${BACKEND_PORT}\n`);
}

main().catch((e) => {
  process.stderr.write(`[demo-server] FATAL: ${e?.stack ?? e}\n`);
  process.exit(1);
});
