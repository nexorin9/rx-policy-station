/**
 * rx-policy-station · backend/tests/adapter/status.test.ts
 *
 * 状态聚合阈值与衍生行为（任务 26 单独文件）：
 *   - 5min / 30min 阈值边界（包含等于临界值 + 等于+1ms / -1ms）
 *   - enabled=false 直接表达 disabled，不参与时效聚合
 *   - last_heartbeat 为 NULL 视为 offline
 *   - last_heartbeat 解析失败（非法 ISO）→ offline（防御性）
 *   - summarizeStatus 聚合 + by_protocol 计数
 *   - countUnpushedRules：无 online 适配器 → 全部 active 视为未下发
 *   - countUnpushedRules：online 适配器的 last_pulled_version 命中的规则不计
 *   - filterByDerivedStatus 按衍生状态过滤
 *
 * 阈值常量来自 src/modules/adapter/types.ts：HEARTBEAT_THRESHOLDS_MS
 *   ONLINE   = 5 * 60_000  ms
 *   DEGRADED = 30 * 60_000 ms
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { registerAdapter, heartbeat, setEnabled, listAdapters } from '../../src/modules/adapter/registry';
import {
  deriveStatus,
  summarizeStatus,
  countUnpushedRules,
  filterByDerivedStatus,
} from '../../src/modules/adapter/status';
import { HEARTBEAT_THRESHOLDS_MS } from '../../src/modules/adapter/types';
import { createVersion } from '../../src/modules/storage/versioning';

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
    TRUNCATE TABLE signoff_ticket CASCADE;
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

const now = new Date('2026-06-29T10:00:00.000Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

describe('status: threshold boundary (5min / 30min)', () => {
  it('threshold constants match spec: ONLINE=5min, DEGRADED=30min', () => {
    expect(HEARTBEAT_THRESHOLDS_MS.ONLINE).toBe(5 * 60_000);
    expect(HEARTBEAT_THRESHOLDS_MS.DEGRADED).toBe(30 * 60_000);
  });

  it('exactly 0ms (just now) → online', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: now.toISOString() }, now)).toBe('online');
  });

  it('exactly 1ms before ONLINE boundary (4min 59s 999ms) → online', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(HEARTBEAT_THRESHOLDS_MS.ONLINE - 1) }, now)).toBe(
      'online',
    );
  });

  it('exactly at ONLINE boundary (5min) → online (<=)', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(HEARTBEAT_THRESHOLDS_MS.ONLINE) }, now)).toBe(
      'online',
    );
  });

  it('1ms past ONLINE boundary (5min + 1ms) → degraded', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(HEARTBEAT_THRESHOLDS_MS.ONLINE + 1) }, now)).toBe(
      'degraded',
    );
  });

  it('exactly at DEGRADED boundary (30min) → degraded (<=)', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(HEARTBEAT_THRESHOLDS_MS.DEGRADED) }, now)).toBe(
      'degraded',
    );
  });

  it('1ms past DEGRADED boundary (30min + 1ms) → offline', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(HEARTBEAT_THRESHOLDS_MS.DEGRADED + 1) }, now)).toBe(
      'offline',
    );
  });

  it('24h stale → offline', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: ago(24 * 60 * 60_000) }, now)).toBe('offline');
  });
});

describe('status: edge cases', () => {
  it('null last_heartbeat → offline', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: null }, now)).toBe('offline');
  });

  it('invalid last_heartbeat string → offline (defensive)', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: 'not-a-date' }, now)).toBe('offline');
  });

  it('enabled=false short-circuits to disabled regardless of heartbeat freshness', () => {
    expect(deriveStatus({ enabled: false, last_heartbeat: now.toISOString() }, now)).toBe('disabled');
    expect(deriveStatus({ enabled: false, last_heartbeat: ago(60_000) }, now)).toBe('disabled');
    expect(deriveStatus({ enabled: false, last_heartbeat: null }, now)).toBe('disabled');
  });
});

describe('status: summarizeStatus aggregation', () => {
  it('aggregates total/online/degraded/offline/disabled + by_protocol', async () => {
    const baseNow = new Date();
    const t = (mins: number) => new Date(baseNow.getTime() - mins * 60_000).toISOString();

    await withClient(async (c) => {
      // online
      const a = await registerAdapter(
        c,
        { vendor: 'A', protocol: 'fhir', endpoint: 'http://a.example' },
        { actor: 'info' },
      );
      await heartbeat(c, a.id, {}, { actor: 'mock' });

      // degraded (10min)
      const b = await registerAdapter(
        c,
        { vendor: 'B', protocol: 'proprietary', endpoint: 'http://b.example' },
        { actor: 'info' },
      );
      await c.query(`UPDATE adapter_registration SET last_heartbeat = $1 WHERE id = $2`, [t(10), b.id]);

      // offline (>30min, fresh enabled)
      const cc = await registerAdapter(
        c,
        { vendor: 'C', protocol: 'hl7v2', endpoint: 'http://c.example' },
        { actor: 'info' },
      );
      await c.query(`UPDATE adapter_registration SET last_heartbeat = $1 WHERE id = $2`, [t(45), cc.id]);

      // disabled
      const d = await registerAdapter(
        c,
        { vendor: 'D', protocol: 'webhook', endpoint: 'http://d.example' },
        { actor: 'info' },
      );
      await setEnabled(c, d.id, false, { actor: 'info' });
    });

    const rows = await withClient((c) => listAdapters(c, {}));
    const summary = await withClient((c) => summarizeStatus(c, rows, baseNow));

    expect(summary.total).toBe(4);
    expect(summary.online).toBe(1);
    expect(summary.degraded).toBe(1);
    expect(summary.offline).toBe(1);
    expect(summary.disabled).toBe(1);
    expect(summary.by_protocol.fhir).toBe(1);
    expect(summary.by_protocol.proprietary).toBe(1);
    expect(summary.by_protocol.hl7v2).toBe(1);
    expect(summary.by_protocol.webhook).toBe(1);
    expect(summary.unpushed_rules).toBe(0); // no active rules
    expect(typeof summary.generated_at).toBe('string');
  });

  it('empty registry → all zeros', async () => {
    const rows = await withClient((c) => listAdapters(c, {}));
    const summary = await withClient((c) => summarizeStatus(c, rows, now));
    expect(summary.total).toBe(0);
    expect(summary.online).toBe(0);
    expect(summary.degraded).toBe(0);
    expect(summary.offline).toBe(0);
    expect(summary.disabled).toBe(0);
    expect(summary.unpushed_rules).toBe(0);
  });
});

describe('status: countUnpushedRules', () => {
  it('no online adapter + N active rules → all N unpushed', async () => {
    // 创建 2 条 active 规则
    for (const name of ['r1', 'r2']) {
      const r = await withClient((c) =>
        c.query<{ id: string }>(
          `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id`,
          [name, 'dose_limit', 'block'],
        ),
      );
      const ruleId = r.rows[0]!.id;
      const v = await tx((c) =>
        createVersion(c, {
          rule_id: ruleId,
          body: { name, category: 'dose_limit', severity: 'block' },
          author: 'author-1',
          state: 'active',
        }),
      );
      await withClient((c) =>
        c.query(
          `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
           VALUES ($1, $2, $3, NULL)`,
          [ruleId, v.version_hash, 'author-1'],
        ),
      );
    }

    // 注册 1 个 enabled adapter 但**不**触发心跳（last_heartbeat=null）→ offline
    await withClient((c) =>
      registerAdapter(c, { vendor: 'off', protocol: 'fhir', endpoint: 'http://off.example' }, { actor: 'info' }),
    );
    const rows = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, rows, now));
    expect(unpushed).toBe(2);
  });

  it('online adapter declares last_pulled_version matching all active hashes → 0 unpushed', async () => {
    // 1 条 active 规则
    const r = await withClient((c) =>
      c.query<{ id: string }>(
        `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id`,
        ['r-pulled', 'dose_limit', 'block'],
      ),
    );
    const ruleId = r.rows[0]!.id;
    const v = await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { name: 'r-pulled', category: 'dose_limit', severity: 'block' },
        author: 'author-1',
        state: 'active',
      }),
    );
    await withClient((c) =>
      c.query(
        `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
         VALUES ($1, $2, $3, NULL)`,
        [ruleId, v.version_hash, 'author-1'],
      ),
    );

    // online adapter 声明已拉取该 version
    const a = await tx((c) =>
      registerAdapter(c, { vendor: 'on', protocol: 'fhir', endpoint: 'http://on.example' }, { actor: 'info' }),
    );
    // 用 NOW() 后立即拉取列表 + 聚合；用 real-time now（与 DB NOW() 一致），保证 deriveStatus=online
    const realNow = new Date();
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: v.version_hash }, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, rows, realNow));
    expect(unpushed).toBe(0);
  });

  it('online adapter declares stale last_pulled_version → all active unpushed', async () => {
    const r = await withClient((c) =>
      c.query<{ id: string }>(
        `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id`,
        ['r-stale', 'dose_limit', 'block'],
      ),
    );
    const ruleId = r.rows[0]!.id;
    const v = await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { name: 'r-stale', category: 'dose_limit', severity: 'block' },
        author: 'author-1',
        state: 'active',
      }),
    );
    await withClient((c) =>
      c.query(
        `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
         VALUES ($1, $2, $3, NULL)`,
        [ruleId, v.version_hash, 'author-1'],
      ),
    );

    const realNow = new Date();
    const a = await tx((c) =>
      registerAdapter(c, { vendor: 'stale', protocol: 'fhir', endpoint: 'http://stale.example' }, { actor: 'info' }),
    );
    await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'old-hash-not-matching' }, { actor: 'mock' }));

    const rows = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, rows, realNow));
    expect(unpushed).toBe(1);
  });
});

describe('status: filterByDerivedStatus', () => {
  const t = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();
  const rows = [
    { enabled: true, last_heartbeat: t(1) }, // online
    { enabled: true, last_heartbeat: t(10) }, // degraded
    { enabled: true, last_heartbeat: t(60) }, // offline
    { enabled: false, last_heartbeat: t(1) }, // disabled
  ] as any[];

  it('online', () => {
    expect(filterByDerivedStatus(rows, 'online', now).length).toBe(1);
  });
  it('degraded', () => {
    expect(filterByDerivedStatus(rows, 'degraded', now).length).toBe(1);
  });
  it('offline', () => {
    expect(filterByDerivedStatus(rows, 'offline', now).length).toBe(1);
  });
  it('disabled', () => {
    expect(filterByDerivedStatus(rows, 'disabled', now).length).toBe(1);
  });
});
