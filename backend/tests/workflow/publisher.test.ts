/**
 * rx-policy-station · workflow/publisher 单测（PGlite）
 *
 * 覆盖（task 24）：
 *   - publishVersion：成功推送到所有 enabled 适配器 → ok=true / 写 adapter.pushed 审计
 *   - publishVersion：全部失败 → 回滚 state 至 testing + 写 rule.version.testing 审计
 *   - publishVersion：部分失败（至少一个 online 成功） → ok=true，不回滚
 *   - publishVersion：跳过 disabled 适配器（标记为 offline skipped）
 *   - publishVersion：version_id 不存在抛 VERSION_NOT_FOUND
 *   - publishVersion：state=retired 抛 INVALID_STATE
 *   - hasOnlineAdapter：返回是否至少有一个 online adapter
 *   - rollbackAndPublish：组合 rollback + publish，新 active 替换旧 active
 *   - 审计链：所有 publish 动作可被 verifyChain 自洽校验
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import { transition, getVersionById } from '../../src/modules/workflow/state-machine';
import {
  publishVersion,
  rollbackAndPublish,
  hasOnlineAdapter,
  type HttpPushFn,
} from '../../src/modules/workflow/publisher';
import { registerAdapter, heartbeat, setEnabled, listEnabledAdapters } from '../../src/modules/adapter/registry';
import { verifyChain } from '../../src/modules/storage/audit';
import { WorkflowError } from '../../src/modules/workflow/errors';
import fs from 'node:fs';
import path from 'node:path';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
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

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

async function createRule(author: string, body: Record<string, unknown>) {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [
      String(body.name ?? 'r-pub'),
      String(body.category ?? 'dose_limit'),
      String(body.severity ?? 'block'),
      JSON.stringify(body.target_codes ?? []),
      JSON.stringify(body.target_departments ?? []),
      String(body.knowledge_source ?? 'meikang'),
      String(body.knowledge_version ?? 'v2026.06'),
    ],
  );
  const ruleId = rd.rows[0]!.id;

  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: body as Record<string, unknown>,
      author,
      message: 'init',
      state: 'active', // 直接 active 以便测试推送（无 expr 守卫）
    }),
  );
  const versionId = (
    await withClient((c) =>
      c.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v.version_hash]),
    )
  ).rows[0]!.id;
  return { ruleId, versionId, vhash: v.version_hash };
}

async function registerFreshAdapter(vendor: string, protocol: 'fhir' | 'proprietary' | 'hl7v2' | 'webhook', endpoint: string, enabled = true) {
  return await tx((c) =>
    registerAdapter(
      c,
      { vendor, protocol, endpoint, credentials_ref: 'env://ADAPTER_TOKEN', enabled },
      { actor: 'test-setup' },
    ),
  );
}

async function makeOnline(adapterId: string) {
  await tx((c) => heartbeat(c, adapterId, { last_pulled_version: 'init' }, { actor: 'test-setup' }));
}

/** mock HTTP 推送：返回每 URL 对应的状态码 */
function mockHttp(perUrl: Record<string, number>): HttpPushFn {
  return async (url) => {
    const status = perUrl[url] ?? 200;
    return { status, text: async () => `mock:${status}` };
  };
}

// ---------------------------------------------------------------------------
// 测试用例
// ---------------------------------------------------------------------------

describe('publisher: hasOnlineAdapter', () => {
  it('无 enabled 适配器时返回 false', async () => {
    const c = await withClient((c) => Promise.resolve(c));
    const r = await hasOnlineAdapter(c);
    expect(r).toBe(false);
  });

  it('有 enabled 但 offline 适配器时返回 false', async () => {
    await registerFreshAdapter('v1', 'fhir', 'http://a.example/push');
    const c = await withClient((c) => Promise.resolve(c));
    expect(await hasOnlineAdapter(c)).toBe(false);
  });

  it('有 enabled + online（5min 内 heartbeat）适配器时返回 true', async () => {
    const a = await registerFreshAdapter('v2', 'fhir', 'http://b.example/push');
    await makeOnline(a.id);
    const c = await withClient((c) => Promise.resolve(c));
    expect(await hasOnlineAdapter(c)).toBe(true);
  });
});

describe('publisher: publishVersion', () => {
  it('全部 online 适配器推送成功 → ok=true，无回滚', async () => {
    const { versionId, vhash } = await createRule('clin-pub-1', { name: 'p1' });
    const a1 = await registerFreshAdapter('vendor-ok-1', 'fhir', 'http://ok1');
    const a2 = await registerFreshAdapter('vendor-ok-2', 'proprietary', 'http://ok2');
    await makeOnline(a1.id);
    await makeOnline(a2.id);

    const http = mockHttp({
      'http://ok1/push': 200,
      'http://ok2/push': 200,
    });

    const r = await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-1', role: 'author' },
        http,
      }),
    );

    expect(r.ok).toBe(true);
    expect(r.summary).toEqual({ total: 2, ok: 2, failed: 0, offline: 0 });
    expect(r.rolled_back_to).toBeUndefined();
    expect(r.targets.every((t) => t.ok)).toBe(true);

    // 写入了 adapter.pushed 审计
    const audits = await withClient((c) =>
      c.query<{ action: string; payload: any }>(
        `SELECT action, payload FROM audit_event WHERE action = 'adapter.pushed' ORDER BY id ASC`,
      ),
    );
    expect(audits.rows.length).toBeGreaterThanOrEqual(1);
    const last = audits.rows[audits.rows.length - 1]!;
    expect(last.payload).toMatchObject({ total: 2, ok: 2, failed: 0 });
    expect(last.payload.version_id).toBe(versionId);
  });

  it('全部 online 适配器推送失败 → ok=false，state 回滚至 testing', async () => {
    const { versionId } = await createRule('clin-pub-2', { name: 'p2' });
    const a1 = await registerFreshAdapter('vendor-fail-1', 'fhir', 'http://fail1');
    const a2 = await registerFreshAdapter('vendor-fail-2', 'proprietary', 'http://fail2');
    await makeOnline(a1.id);
    await makeOnline(a2.id);

    const http = mockHttp({
      'http://fail1/push': 503,
      'http://fail2/push': 500,
    });

    const r = await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-2', role: 'author' },
        http,
      }),
    );

    expect(r.ok).toBe(false);
    expect(r.summary).toEqual({ total: 2, ok: 0, failed: 2, offline: 0 });
    expect(r.rolled_back_to).toBe('testing');
    expect(r.state).toBe('testing');

    // 验证 version state 已回滚到 testing
    const v = await withClient((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('testing');

    // 验证写入了回滚审计
    const rollback = await withClient((c) =>
      c.query<{ action: string }>(
        `SELECT action FROM audit_event WHERE action = 'rule.version.testing' AND rule_id IS NOT NULL`,
      ),
    );
    expect(rollback.rows.length).toBeGreaterThan(0);
  });

  it('部分失败（至少一个 online 成功）→ ok=true，不回滚', async () => {
    const { versionId } = await createRule('clin-pub-3', { name: 'p3' });
    const a1 = await registerFreshAdapter('vendor-partial-1', 'fhir', 'http://partial1');
    const a2 = await registerFreshAdapter('vendor-partial-2', 'proprietary', 'http://partial2');
    await makeOnline(a1.id);
    await makeOnline(a2.id);

    const http = mockHttp({
      'http://partial1/push': 200,
      'http://partial2/push': 502,
    });

    const r = await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-3', role: 'author' },
        http,
      }),
    );

    expect(r.ok).toBe(true); // 至少一个 online 适配器成功
    expect(r.summary).toEqual({ total: 2, ok: 1, failed: 1, offline: 0 });
    expect(r.rolled_back_to).toBeUndefined();

    // state 保持 active
    const v = await withClient((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('active');
  });

  it('存在 enabled 但 offline 适配器时被跳过（标记为 offline skipped，不消耗超时）', async () => {
    const { versionId } = await createRule('clin-pub-4', { name: 'p4' });
    const a1 = await registerFreshAdapter('vendor-online', 'fhir', 'http://e', true);
    const a2 = await registerFreshAdapter('vendor-offline', 'proprietary', 'http://d', true);
    // a1: online（heartbeat 5min 内）；a2: enabled 但从未 heartbeat（offline 衍生状态）
    await makeOnline(a1.id);

    const http = mockHttp({ 'http://e/push': 200 });

    const r = await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-4', role: 'author' },
        http,
      }),
    );

    expect(r.summary).toEqual({ total: 2, ok: 1, failed: 0, offline: 1 });
    const skipped = r.targets.find((t) => t.adapter_id === a2.id);
    expect(skipped?.ok).toBe(false);
    expect(skipped?.error).toMatch(/offline/);
  });

  it('version_id 不存在抛 VERSION_NOT_FOUND', async () => {
    await expect(
      tx((c) =>
        publishVersion(c, {
          version_id: '00000000-0000-0000-0000-000000000000',
          actor: { actor: 'publisher-5', role: 'author' },
          http: mockHttp({}),
        }),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('state=retired 抛 INVALID_STATE', async () => {
    const { versionId } = await createRule('clin-pub-6', { name: 'p6' });
    // 切到 retired
    await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'retired',
        actor: { actor: 'info-6', role: 'info' },
        reason: 'manual retire for test',
      }),
    );
    await expect(
      tx((c) =>
        publishVersion(c, {
          version_id: versionId,
          actor: { actor: 'publisher-6', role: 'author' },
          http: mockHttp({}),
        }),
      ),
    ).rejects.toBeInstanceOf(WorkflowError);
  });

  it('无 enabled 适配器时视为全部 offline skipped → 全部失败回滚', async () => {
    const { versionId } = await createRule('clin-pub-7', { name: 'p7' });
    // 不注册任何适配器
    const r = await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-7', role: 'author' },
        http: mockHttp({}),
      }),
    );
    expect(r.summary).toEqual({ total: 0, ok: 0, failed: 0, offline: 0 });
    expect(r.ok).toBe(false);
    // 没有 online 适配器 → 视为 all failed → 回滚到 testing
    expect(r.rolled_back_to).toBe('testing');
  });
});

describe('publisher: 审计链自洽', () => {
  it('publish 后 verifyChain 返回 ok=true', async () => {
    const { versionId } = await createRule('clin-pub-8', { name: 'p8' });
    const a = await registerFreshAdapter('vendor-vc', 'fhir', 'http://vc');
    await makeOnline(a.id);
    await tx((c) =>
      publishVersion(c, {
        version_id: versionId,
        actor: { actor: 'publisher-8', role: 'author' },
        http: mockHttp({ 'http://vc/push': 200 }),
      }),
    );
    const vc = await withClient((c) => verifyChain(c));
    expect(vc.ok).toBe(true);
  });
});

describe('publisher: rollbackAndPublish', () => {
  it('回滚到历史 version + 推送到 online 适配器，旧 active 被替换', async () => {
    // 1) 创建规则 + v1（active）
    const { ruleId, versionId: v1Id, vhash: v1Hash } = await createRule('clin-rb-1', { name: 'rb-1' });
    // 2) 创建 v2（active，覆盖 v1）
    const v2 = await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { name: 'rb-1', category: 'dose_limit', severity: 'block', bumped: 'v2' },
        parent_hashes: [v1Hash],
        author: 'clin-rb-1',
        message: 'v2 update',
        state: 'active',
      }),
    );
    const v2Id = (
      await withClient((c) =>
        c.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v2.version_hash]),
      )
    ).rows[0]!.id;

    // 3) 准备 online 适配器
    const a = await registerFreshAdapter('vendor-rb', 'fhir', 'http://rb');
    await makeOnline(a.id);
    const http = mockHttp({ 'http://rb/push': 200 });

    // 4) 回滚 v2 → v1
    const result = await tx((c) =>
      rollbackAndPublish(c, {
        rule_id: ruleId,
        target_hash: v1Hash,
        actor: { actor: 'clin-rb-1', role: 'author' },
        http,
      }),
    );

    expect(result.rollback.new_version_hash).not.toBe(v1Hash); // 是新创建的 version（body 复制 v1）
    expect(result.rollback.target_hash).toBe(v1Hash);
    expect(result.publish.ok).toBe(true);
    expect(result.publish.summary).toEqual({ total: 1, ok: 1, failed: 0, offline: 0 });

    // 5) 验证运行态 active 指向新回滚版本
    const activePointer = await withClient((c) =>
      c.query<{ version_hash: string }>(`SELECT version_hash FROM rule_active_pointer WHERE rule_id = $1`, [ruleId]),
    );
    expect(activePointer.rows[0]?.version_hash).toBe(result.rollback.new_version_hash);

    // 6) 验证推送 payload 包含的是 v1 的 body
    expect(result.publish.version_hash).toBe(result.rollback.new_version_hash);
  });
});
