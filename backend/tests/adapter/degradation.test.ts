/**
 * rx-policy-station · backend/tests/adapter/degradation.test.ts
 *
 * 任务 29 — 适配器断连降级 / 未下发告警 / 状态面板数据接口：
 *   - onlineAdapters / offlineAdapters / statusCounts 衍生过滤
 *   - hasAnyOnlineAdapter 简单布尔查询
 *   - buildUnpushedAlert：online 适配器 vs active 规则集 vs 拉取版本号 → unpushed_hashes
 *   - decidePublishGate：online 数为 0 且 must_have_online 时 can_publish=false
 *   - assertPublishGateAllows：can_publish=false 时抛 WorkflowError(ADAPTER_OFFLINE_BLOCKS_PUBLISH)
 *   - assertActiveAdaptersOnline：从 DB 取所有 enabled 适配器；DB 实时判定
 *
 * 测试覆盖（10 个 it）：
 *   1. 空注册表 → hasAnyOnlineAdapter=false
 *   2. 仅 enabled 但无 heartbeat → offline（衍生），不算 online
 *   3. 注册 1 个 + heartbeat 后 → online
 *   4. 1 个 enabled+online，2 个 enabled+offline（last_heartbeat=NULL 或 stale）
 *   5. buildUnpushedAlert：无 active 规则 → unpushed_count=0
 *   6. buildUnpushedAlert：3 条 active，online 适配器无 last_pulled_version → 3 条全部未下发
 *   7. buildUnpushedAlert：online 适配器 last_pulled_version 命中 1 条 → 2 条未下发
 *   8. decidePublishGate：无 online + must_have_online=true → can_publish=false
 *   9. decidePublishGate：1 个 online → can_publish=true
 *  10. assertActiveAdaptersOnline：DB 调用，无适配器时 throw ADAPTER_OFFLINE_BLOCKS_PUBLISH
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { registerAdapter, heartbeat } from '../../src/modules/adapter/registry';
import { createVersion } from '../../src/modules/storage/versioning';
import {
  onlineAdapters,
  offlineAdapters,
  hasAnyOnlineAdapter,
  buildUnpushedAlert,
  decidePublishGate,
  assertPublishGateAllows,
  assertActiveAdaptersOnline,
  statusCounts,
} from '../../src/modules/adapter/degradation';
import { listAdapters } from '../../src/modules/adapter/registry';
import { WorkflowError } from '../../src/modules/workflow/errors';
import { summarizeStatus } from '../../src/modules/adapter/status';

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
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER USER;
  `);
  await pg.exec(`
    TRUNCATE TABLE audit_event RESTART IDENTITY CASCADE;
    TRUNCATE TABLE adapter_registration CASCADE;
    TRUNCATE TABLE rule_active_pointer CASCADE;
    TRUNCATE TABLE rule_version CASCADE;
    TRUNCATE TABLE rule_definition CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await closePool();
});

const NOW = new Date('2026-06-29T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
// PGlite 的 NOW() 不一定等于墙钟；用 last_heartbeat 实际写入时间作为「实时 now」基准
async function realNow(rows: Array<{ last_heartbeat: string | null }>): Promise<Date> {
  const dates = rows.map((r) => (r.last_heartbeat ? new Date(r.last_heartbeat) : null)).filter(Boolean) as Date[];
  if (dates.length === 0) return new Date();
  return new Date(Math.max(...dates.map((d) => d.getTime())));
}

// 注册 1 条 enabled adapter 并可选 heartbeat；返回 row id
async function reg(vendor: string, endpoint = `http://${vendor}.example`, protocol: 'fhir' | 'proprietary' | 'hl7v2' | 'webhook' = 'fhir') {
  return await tx((c) =>
    registerAdapter(
      c,
      { vendor, protocol, endpoint, credentials_ref: 'env://ADAPTER_TOKEN' },
      { actor: 'test-setup' },
    ),
  );
}

// 创 1 条 active rule（rule_definition + rule_version + rule_active_pointer）
async function makeActiveRule(name: string, body: Record<string, unknown>, author = 'clin'): Promise<string> {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [
      name,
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
      body: { name, ...body },
      author,
      state: 'active',
    }),
  );
  await pg.query(
    `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
     VALUES ($1, $2, $3, NULL)`,
    [ruleId, v.version_hash, author],
  );
  return v.version_hash;
}

describe('degradation: simple online/offline filtering', () => {
  it('空注册表 → hasAnyOnlineAdapter=false，onlineAdapters=[], offlineAdapters=[]', async () => {
    const rows = await withClient((c) => listAdapters(c, {}));
    expect(rows.length).toBe(0);
    expect(hasAnyOnlineAdapter(rows, NOW)).toBe(false);
    expect(onlineAdapters(rows, NOW)).toEqual([]);
    expect(offlineAdapters(rows, NOW)).toEqual([]);
  });

  it('仅 enabled 但无 heartbeat → offline 衍生，不算 online', async () => {
    const a = await reg('no-heartbeat');
    const rows = await withClient((c) => listAdapters(c, {}));
    expect(rows.length).toBe(1);
    expect(hasAnyOnlineAdapter(rows, NOW)).toBe(false);
    expect(onlineAdapters(rows, NOW)).toEqual([]);
    expect(offlineAdapters(rows, NOW).map((r) => r.id)).toEqual([a.id]);
  });

  it('注册 + heartbeat 后 → 衍生为 online', async () => {
    const a = await reg('healthy');
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'init' }, { actor: 'test-setup' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    expect(hasAnyOnlineAdapter(rows, now)).toBe(true);
    expect(onlineAdapters(rows, now).map((r) => r.id)).toEqual([a.id]);
    expect(offlineAdapters(rows, now)).toEqual([]);
  });

  it('混合：1 个 online + 2 个 offline（last_heartbeat=NULL / >30min）', async () => {
    const on = await reg('on');
    await tx((c) => heartbeat(c, on.id, {}, { actor: 'mock' }));
    await reg('off-no-hb');
    const stale = await reg('off-stale');
    await pg.query(`UPDATE adapter_registration SET last_heartbeat = $1 WHERE id = $2`, [
      ago(31 * 60_000),
      stale.id,
    ]);
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    expect(rows.length).toBe(3);
    expect(hasAnyOnlineAdapter(rows, now)).toBe(true);
    expect(onlineAdapters(rows, now).length).toBe(1);
    expect(offlineAdapters(rows, now).length).toBe(2);
    const counts = statusCounts(rows, now);
    expect(counts.online).toBe(1);
    expect(counts.offline).toBe(2);
    expect(counts.degraded).toBe(0);
    expect(counts.disabled).toBe(0);
  });
});

describe('degradation: buildUnpushedAlert', () => {
  it('无 active 规则 → unpushed_count=0, has_unpushed=false', async () => {
    const a = await reg('up');
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    const alert = await withClient((c) => buildUnpushedAlert(c, rows, now));
    expect(alert.active_hashes).toEqual([]);
    expect(alert.unpushed_hashes).toEqual([]);
    expect(alert.unpushed_count).toBe(0);
    expect(alert.has_unpushed).toBe(false);
    expect(alert.online_adapters.length).toBe(1);
  });

  it('3 条 active + online 适配器无 last_pulled_version → 3 条全部未下发', async () => {
    await makeActiveRule('a1', {});
    await makeActiveRule('a2', {});
    await makeActiveRule('a3', {});
    const a = await reg('up-no-pull');
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' })); // heartbeat 但不声明 last_pulled_version
    const rows = await withClient((c) => listAdapters(c, {}));
    const alert = await withClient((c) => buildUnpushedAlert(c, rows, NOW));
    expect(alert.active_hashes.length).toBe(3);
    expect(alert.unpushed_count).toBe(3);
    expect(alert.has_unpushed).toBe(true);
    expect(new Set(alert.unpushed_hashes)).toEqual(new Set(alert.active_hashes));
  });

  it('online 适配器 last_pulled_version 命中 1 条 → 2 条未下发（前端 banner 条件）', async () => {
    const h1 = await makeActiveRule('hit', {});
    await makeActiveRule('miss1', {});
    await makeActiveRule('miss2', {});
    const a = await reg('up');
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: h1 }, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    const alert = await withClient((c) => buildUnpushedAlert(c, rows, now));
    expect(alert.unpushed_count).toBe(2);
    expect(alert.unpushed_hashes.includes(h1)).toBe(false);
    expect(alert.pulled_hashes).toEqual([h1]);
    expect(alert.has_unpushed).toBe(true);
  });
});

describe('degradation: decidePublishGate + assertPublishGateAllows', () => {
  it('无 online + must_have_online=true → can_publish=false, reason=NO_ONLINE_ADAPTER', async () => {
    await reg('just-registered'); // 仅注册，无 heartbeat → offline
    const rows = await withClient((c) => listAdapters(c, {}));
    const decision = await withClient((c) =>
      decidePublishGate(c, rows, { must_have_online: true, now: NOW }),
    );
    expect(decision.can_publish).toBe(false);
    expect(decision.online_count).toBe(0);
    expect(decision.offline_count).toBe(1);
    expect(decision.reason).toBe('NO_ONLINE_ADAPTER');
  });

  it('must_have_online=false + 0 online → can_publish=true（场景：仅查看不阻断）', async () => {
    await reg('just-registered');
    const rows = await withClient((c) => listAdapters(c, {}));
    const decision = await withClient((c) =>
      decidePublishGate(c, rows, { must_have_online: false, now: NOW }),
    );
    expect(decision.can_publish).toBe(true);
    expect(decision.reason).toBe(null);
  });

  it('1 个 online → can_publish=true, online_count=1', async () => {
    const a = await reg('healthy');
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    const decision = await withClient((c) =>
      decidePublishGate(c, rows, { must_have_online: true, now }),
    );
    expect(decision.can_publish).toBe(true);
    expect(decision.online_count).toBe(1);
    expect(decision.offline_count).toBe(0);
  });

  it('assertPublishGateAllows(can_publish=false) → throw WorkflowError(ADAPTER_OFFLINE_BLOCKS_PUBLISH)', () => {
    expect(() =>
      assertPublishGateAllows({
        can_publish: false,
        online_count: 0,
        offline_count: 1,
        disabled_count: 0,
        unpushed_rules: 0,
        reason: 'NO_ONLINE_ADAPTER',
      }),
    ).toThrowError(WorkflowError);

    try {
      assertPublishGateAllows({
        can_publish: false,
        online_count: 0,
        offline_count: 1,
        disabled_count: 0,
        unpushed_rules: 0,
        reason: 'NO_ONLINE_ADAPTER',
      });
    } catch (e: any) {
      expect(e).toBeInstanceOf(WorkflowError);
      expect(e.code).toBe('ADAPTER_OFFLINE_BLOCKS_PUBLISH');
      expect(e.details?.online_count).toBe(0);
      expect(e.details?.offline_count).toBe(1);
    }
  });

  it('assertPublishGateAllows(can_publish=true) → noop', () => {
    expect(() =>
      assertPublishGateAllows({
        can_publish: true,
        online_count: 1,
        offline_count: 0,
        disabled_count: 0,
        unpushed_rules: 0,
        reason: null,
      }),
    ).not.toThrow();
  });
});

describe('degradation: assertActiveAdaptersOnline（DB-backed）', () => {
  it('注册表为空 → throw ADAPTER_OFFLINE_BLOCKS_PUBLISH', async () => {
    await expect(
      withClient((c) => assertActiveAdaptersOnline(c)),
    ).rejects.toMatchObject({ code: 'ADAPTER_OFFLINE_BLOCKS_PUBLISH' });
  });

  it('仅有 enabled 但无 heartbeat → throw ADAPTER_OFFLINE_BLOCKS_PUBLISH', async () => {
    await reg('only-registered');
    await expect(
      withClient((c) => assertActiveAdaptersOnline(c)),
    ).rejects.toMatchObject({ code: 'ADAPTER_OFFLINE_BLOCKS_PUBLISH' });
  });

  it('1 个 enabled + heartbeat → 返回 decision 且 can_publish=true', async () => {
    const a = await reg('healthy');
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const decision = await withClient((c) => assertActiveAdaptersOnline(c));
    expect(decision.can_publish).toBe(true);
    expect(decision.online_count).toBe(1);
  });
});

describe('degradation: 状态面板数据接口一致性（汇总 + 衍生）', () => {
  it('summarizeStatus 输出与 statusCounts + buildUnpushedAlert 保持一致', async () => {
    const a = await reg('ok');
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    await reg('off');
    const rows = await withClient((c) => listAdapters(c, {}));
    const now = await realNow(rows);
    const summary = await withClient((c) => summarizeStatus(c, rows, now));
    const counts = statusCounts(rows, now);
    expect(summary.online).toBe(counts.online);
    expect(summary.offline).toBe(counts.offline);
    expect(summary.disabled).toBe(counts.disabled);
    expect(summary.total).toBe(rows.length);
    expect(rows.length).toBe(2);
  });
});
