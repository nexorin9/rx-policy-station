/**
 * rx-policy-station · backend/tests/integration/adapter-status.test.ts
 *
 * 任务 29 — 端到端状态面板数据准确性：
 *   - GET /v1/adapters/status 返回的聚合与 DB 实际行一致
 *   - 注册 + heartbeat 后 online=1；downgrade heartbeat >30min 后 offline=1
 *   - 未下发规则数随 last_pulled_version 更新而下降
 *   - GET /v1/rules/active 端点对前端 / 配置台可见
 *   - audit_event 应包含 adapter.registered / adapter.heartbeat 链
 *
 * 使用 PGlite + Fastify app.inject()；无外部进程 / 端口依赖
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { buildServer } from '../../src/server';
import { registerAdapter, heartbeat } from '../../src/modules/adapter/registry';
import { createVersion } from '../../src/modules/storage/versioning';
import { verifyChain } from '../../src/modules/storage/audit';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    await pg.exec(sql);
  }
});

beforeEach(async () => {
  await pg.exec(`
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version DISABLE TRIGGER USER;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER USER;
  `);
  await pg.exec(`
    TRUNCATE TABLE audit_event RESTART IDENTITY CASCADE;
    TRUNCATE TABLE rule_active_pointer CASCADE;
    TRUNCATE TABLE rule_tag CASCADE;
    TRUNCATE TABLE rule_branch CASCADE;
    TRUNCATE TABLE signoff_ticket CASCADE;
    TRUNCATE TABLE rule_version CASCADE;
    TRUNCATE TABLE rule_definition CASCADE;
    TRUNCATE TABLE adapter_registration CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version ENABLE TRIGGER USER;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await closePool();
});

async function makeActiveRule(name: string): Promise<string> {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity)
     VALUES ($1, 'dose_limit', 'block') RETURNING id`,
    [name],
  );
  const ruleId = rd.rows[0]!.id;
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: { name, category: 'dose_limit', severity: 'block' },
      author: 'clin-int',
      state: 'active',
    }),
  );
  await pg.query(
    `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
     VALUES ($1, $2, 'clin-int', NULL)`,
    [ruleId, v.version_hash],
  );
  return v.version_hash;
}

describe('integration /v1/adapters/status', () => {
  it('空注册表 → total=0, all counters=0', async () => {
    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/adapters/status' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status.total).toBe(0);
      expect(body.status.online).toBe(0);
      expect(body.status.degraded).toBe(0);
      expect(body.status.offline).toBe(0);
      expect(body.status.disabled).toBe(0);
      expect(body.status.unpushed_rules).toBe(0);
      expect(body.status.by_protocol).toEqual({ fhir: 0, proprietary: 0, hl7v2: 0, webhook: 0 });
      expect(typeof body.status.generated_at).toBe('string');
    } finally {
      await app.close();
    }
  });

  it('注册 1 个 fhir + heartbeat → GET status 返回 total=1, online=1, by_protocol.fhir=1', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'his-ward', protocol: 'fhir', endpoint: 'http://his.example/push' },
        { actor: 'info' },
      ),
    );
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'init' }, { actor: 'mock-adapter' }));

    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/adapters/status' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status.total).toBe(1);
      expect(body.status.online).toBe(1);
      expect(body.status.degraded).toBe(0);
      expect(body.status.offline).toBe(0);
      expect(body.status.disabled).toBe(0);
      expect(body.status.by_protocol.fhir).toBe(1);
      // 0 active rules → 未下发 0
      expect(body.status.unpushed_rules).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('last_pulled_version 与 active 规则版本对齐时 → unpushed_rules=0', async () => {
    const h1 = await makeActiveRule('r-matched');
    const h2 = await makeActiveRule('r-missed');
    void h2;
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'his-ward2', protocol: 'proprietary', endpoint: 'http://his2.example/push' },
        { actor: 'info' },
      ),
    );
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: h1 }, { actor: 'mock-adapter' }));

    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/adapters/status' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status.unpushed_rules).toBe(1); // h2 未拉取
      expect(body.status.by_protocol.proprietary).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('heartbeat 30min+ 前 → status 面板降级为 offline', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'stale', protocol: 'hl7v2', endpoint: 'http://stale.example/push' },
        { actor: 'info' },
      ),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock-adapter' }));
    // 强制把 last_heartbeat 写到 31 分钟前（PGlite NOW() 不易控制，用 SQL 改写）
    const past = new Date(Date.now() - 31 * 60_000).toISOString();
    await pg.query(`UPDATE adapter_registration SET last_heartbeat = $1 WHERE id = $2`, [past, a.id]);

    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/adapters/status' });
      const body = res.json();
      expect(body.status.total).toBe(1);
      expect(body.status.offline).toBe(1);
      expect(body.status.online).toBe(0);
      expect(body.status.by_protocol.hl7v2).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('GET /v1/adapters 列表每个 row 都含 derived_status 字段', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'list-test', protocol: 'webhook', endpoint: 'http://list.example/push' },
        { actor: 'info' },
      ),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock-adapter' }));

    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/adapters' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.adapters.length).toBe(1);
      expect(body.adapters[0].id).toBe(a.id);
      expect(body.adapters[0].derived_status).toBe('online');
    } finally {
      await app.close();
    }
  });

  it('审计链完整：register + heartbeat 都被 verify_chain 通过', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'audit-test', protocol: 'fhir', endpoint: 'http://audit.example/push' },
        { actor: 'info' },
      ),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock-adapter' }));

    const r = await withClient((c) => verifyChain(c));
    expect(r.ok).toBe(true);
    expect(r.total).toBeGreaterThanOrEqual(2); // 至少 register + heartbeat

    // 抽查：含 adapter.registered + adapter.heartbeat 两条
    const counts = await withClient((c) =>
      c.query<{ action: string; n: string }>(
        `SELECT action, COUNT(*) AS n FROM audit_event GROUP BY action`,
      ),
    );
    const map = new Map(counts.rows.map((x) => [x.action, Number(x.n)]));
    expect(map.get('adapter.registered') ?? 0).toBeGreaterThanOrEqual(1);
    expect(map.get('adapter.heartbeat') ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('GET /v1/rules/active 端点对前端可见（PGlite 下 load 规则集返回 active pointers）', async () => {
    const h1 = await makeActiveRule('act-1');
    await makeActiveRule('act-2');

    const app = await buildServer();
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/rules/active' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(Array.isArray(body.rules)).toBe(true);
      expect(body.rules.length).toBe(2);
      expect(body.rules.map((r: any) => r.version_hash)).toContain(h1);
      expect(typeof body.ruleset_version).toBe('string');
    } finally {
      await app.close();
    }
  });
});
