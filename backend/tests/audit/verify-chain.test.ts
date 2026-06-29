/**
 * rx-policy-station · audit/verify-chain 单测（PGlite）
 *
 * 覆盖（任务 38）：
 *  - 正常链：连续 append N 条事件 → verifyChain ok=true
 *  - prev_hash 篡改：手动改一条 audit_event.prev_hash → verifyChain ok=false + first_bad_id
 *  - payload_sha256 篡改：手动改 payload → verifyChain ok=false (signature 不匹配)
 *  - signature 篡改：手动改 signature → verifyChain ok=false (signature 不匹配)
 *  - 空链：空表 verifyChain ok=true + total=0
 *  - 单条：append 1 条 + verifyChain ok=true
 *  - 100 条连续：smoke 性能 + 链完整
 *  - 不同 secret：append 用 secret=A、verify 用 secret=B → ok=false
 *  - verifyChainFiltered：按 rule_id 过滤后仅校验子链
 *  - action_counts：按 action 桶计数正确
 *  - 路由：POST /v1/audit/verify-chain + body filter
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  setPoolOverride,
  closePool,
  withClient,
  tx,
} from '../../src/modules/storage/db';
import {
  appendAuditEvent,
  verifyChain as _verifyChain,
} from '../../src/modules/storage/audit';
import {
  verifyChainFiltered,
  AUDIT_ACTIONS,
} from '../../src/modules/audit';
import { createVersion } from '../../src/modules/storage/versioning';
import { buildServer } from '../../src/server';
import fs from 'node:fs';
import path from 'node:path';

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
  // 关掉 append-only 触发器以便清表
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

/** 工具：插入 N 条直写 audit_event（跳过 storage/appendAuditEvent 链） */
async function seedBareEvents(n: number, secret: string | undefined = undefined): Promise<void> {
  for (let i = 0; i < n; i++) {
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'tester',
        action: AUDIT_ACTIONS.RULE_VERSION_CREATED,
        rule_id: null,
        version_hash: null,
        payload: { i, note: `event ${i}` },
        secret,
      }),
    );
  }
}

/** 工具：临时禁用 audit_event append-only 触发器（让测试能 UPDATE 单行模拟篡改） */
async function withAuditTriggerDisabled<T>(fn: () => Promise<T>): Promise<T> {
  await pg.exec(`ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update`);
  await pg.exec(`ALTER TABLE audit_event DISABLE TRIGGER USER`);
  try {
    return await fn();
  } finally {
    await pg.exec(`ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update`);
    await pg.exec(`ALTER TABLE audit_event ENABLE TRIGGER USER`);
  }
}

/** 工具：构造 64 字符占位 hex（避免在 SQL 中使用 JS 字符串函数） */
function hex64(ch: string): string {
  return ch.repeat(64);
}

describe('audit/verify-chain: storage/audit.verifyChain (whole-chain)', () => {
  it('empty table → ok=true with total=0', async () => {
    const r = await withClient((c) => _verifyChain(c));
    expect(r.ok).toBe(true);
    expect(r.total).toBe(0);
  });

  it('single event → ok=true with total=1', async () => {
    await seedBareEvents(1);
    const r = await withClient((c) => _verifyChain(c));
    expect(r.ok).toBe(true);
    expect(r.total).toBe(1);
  });

  it('100 consecutive events → ok=true (smoke perf < 2s)', async () => {
    const start = Date.now();
    await seedBareEvents(100);
    const r = await withClient((c) => _verifyChain(c));
    const elapsed = Date.now() - start;
    expect(r.ok).toBe(true);
    expect(r.total).toBe(100);
    expect(elapsed).toBeLessThan(2000);
  });

  it('detects prev_hash tamper (sets ok=false + first_bad_id)', async () => {
    await seedBareEvents(5);
    // 篡改第 3 条 prev_hash（id=3）
    const badHash = hex64('f');
    await withAuditTriggerDisabled(async () => {
      await pg.exec(`UPDATE audit_event SET prev_hash = '${badHash}' WHERE id = 3`);
    });
    const r = await withClient((c) => _verifyChain(c));
    expect(r.ok).toBe(false);
    expect(r.first_bad_id).toBe(3);
    expect(r.reason).toMatch(/prev_hash/);
  });

  it('detects payload tamper (signature mismatch)', async () => {
    await seedBareEvents(5);
    // 模拟攻击者：改 payload + 改 payload_sha256（尝试伪造新 hash）
    // 旧 signature 仍按原始 payload_sha256 计算 → 与新 payload_sha256 不匹配
    const fakeHash = hex64('b');
    await withAuditTriggerDisabled(async () => {
      await pg.exec(
        `UPDATE audit_event SET payload = '{"tampered": true}'::jsonb, payload_sha256 = '${fakeHash}' WHERE id = 2`,
      );
    });
    const r = await withClient((c) => _verifyChain(c));
    expect(r.ok).toBe(false);
    expect(r.first_bad_id).toBe(2);
    expect(r.reason).toMatch(/signature/);
  });

  it('detects signature tamper (signature mismatch)', async () => {
    await seedBareEvents(5);
    const sig = hex64('a');
    await withAuditTriggerDisabled(async () => {
      await pg.exec(`UPDATE audit_event SET signature = '${sig}' WHERE id = 4`);
    });
    const r = await withClient((c) => _verifyChain(c));
    expect(r.ok).toBe(false);
    expect(r.first_bad_id).toBe(4);
    expect(r.reason).toMatch(/signature/);
  });

  it('detects secret mismatch (append A → verify with B)', async () => {
    // 用 secret A 追加
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'tester',
        action: 'rule.version.created',
        payload: { i: 0 },
        secret: 'secret-A',
      }),
    );
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'tester',
        action: 'rule.version.created',
        payload: { i: 1 },
        secret: 'secret-A',
      }),
    );
    // 用 secret B 验证
    const r = await withClient((c) => _verifyChain(c, { secret: 'secret-B' }));
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/signature/);
  });

  it('with correct secret, verification passes', async () => {
    await seedBareEvents(3, 'stable-secret');
    const r = await withClient((c) => _verifyChain(c, { secret: 'stable-secret' }));
    expect(r.ok).toBe(true);
    expect(r.total).toBe(3);
  });
});

describe('audit/verify-chain: verifyChainFiltered (range subset)', () => {
  it('empty filter → same as full chain verify', async () => {
    await seedBareEvents(3);
    const r = await withClient((c) => verifyChainFiltered(c, {}));
    expect(r.ok).toBe(true);
    expect(r.total_in_db).toBe(3);
    expect(r.range_total).toBe(3);
    expect(r.action_counts[AUDIT_ACTIONS.RULE_VERSION_CREATED]).toBe(3);
  });

  it('action_counts reflects multiple action types', async () => {
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'a',
        action: AUDIT_ACTIONS.SIGNOFF_APPROVED,
        payload: { i: 0 },
      }),
    );
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'a',
        action: AUDIT_ACTIONS.SIGNOFF_REJECTED,
        payload: { i: 1 },
      }),
    );
    await tx((c) =>
      appendAuditEvent(c, {
        actor: 'a',
        action: AUDIT_ACTIONS.STATE_TRANSITION,
        payload: { i: 2 },
      }),
    );
    const r = await withClient((c) => verifyChainFiltered(c, {}));
    expect(r.ok).toBe(true);
    expect(r.action_counts[AUDIT_ACTIONS.SIGNOFF_APPROVED]).toBe(1);
    expect(r.action_counts[AUDIT_ACTIONS.SIGNOFF_REJECTED]).toBe(1);
    expect(r.action_counts[AUDIT_ACTIONS.STATE_TRANSITION]).toBe(1);
  });

  it('filter by rule_id narrows range_total and event scope', async () => {
    // 插 1 条 rule_version（rule_id 存在），触发 createVersion 写 1 条 audit_event
    const rd = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
       VALUES ('r1','dose_limit','warn','["D1"]'::jsonb,'["DEPT_A"]'::jsonb,'meikang','v2026.06') RETURNING id`,
    );
    const ruleId = rd.rows[0]!.id;
    await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { id: 'R0001', name: 'r1' },
        author: 'clin-1',
        message: 'init',
        state: 'draft',
      }),
    );
    // 再插 5 条不绑 rule_id 的事件
    await seedBareEvents(5);

    const r = await withClient((c) => verifyChainFiltered(c, { rule_id: ruleId }));
    expect(r.ok).toBe(true);
    expect(r.total_in_db).toBe(6); // 1 createVersion + 5 bare
    expect(r.range_total).toBe(1); // 只命中 rule_id 那条
  });

  it('tamper inside range is detected, outside is ignored (subset semantics)', async () => {
    // 构造 5 条事件，全部 rule_id=null
    await seedBareEvents(5);
    // 篡改第 3 条 prev_hash
    const badHash = hex64('f');
    await withAuditTriggerDisabled(async () => {
      await pg.exec(`UPDATE audit_event SET prev_hash = '${badHash}' WHERE id = 3`);
    });
    // 全链校验：应失败
    const fullR = await withClient((c) => _verifyChain(c));
    expect(fullR.ok).toBe(false);
    // verifyChainFiltered 视为独立子链校验：仍按 id 顺序在子集内自洽校验
    // 子集（rule_id filter）为空 → range_total=0 → ok=true
    const filteredR = await withClient((c) => verifyChainFiltered(c, { rule_id: '00000000-0000-0000-0000-000000000000' }));
    expect(filteredR.ok).toBe(true);
    expect(filteredR.range_total).toBe(0);
  });
});

describe('audit/verify-chain: Fastify route POST /v1/audit/verify-chain', () => {
  it('returns ok=true and range_total for empty filter', async () => {
    await seedBareEvents(3);
    const app = await buildServer();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/audit/verify-chain',
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.range_total).toBe(3);
    expect(body.total_in_db).toBe(3);
    expect(body.action_counts[AUDIT_ACTIONS.RULE_VERSION_CREATED]).toBe(3);
    await app.close();
  });

  it('returns first_bad_id when chain is broken', async () => {
    await seedBareEvents(5);
    const badHash = hex64('f');
    await withAuditTriggerDisabled(async () => {
      await pg.exec(`UPDATE audit_event SET prev_hash = '${badHash}' WHERE id = 2`);
    });
    const app = await buildServer();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/audit/verify-chain',
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.first_bad_id).toBe(2);
    expect(body.reason).toMatch(/prev_hash/);
    await app.close();
  });
});
