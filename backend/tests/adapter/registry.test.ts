/**
 * rx-policy-station · backend/tests/adapter/registry.test.ts
 *
 * 覆盖：
 *   - registerAdapter CRUD + audit
 *   - heartbeat 刷新 last_heartbeat + 写入 adapter.heartbeat audit
 *   - listAdapters 按 protocol/enabled 过滤
 *   - deleteAdapter 注销 + 审计
 *   - 唯一约束 (vendor, protocol, endpoint) 拒绝重复注册
 *   - status 聚合阈值（5min online / 30min degraded / >30min offline）
 *   - credentials_ref 仅存路径/URI（绝不存明文）
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient } from '../../src/modules/storage/db';
import {
  registerAdapter,
  listAdapters,
  getAdapter,
  deleteAdapter,
  heartbeat,
  setEnabled,
} from '../../src/modules/adapter/registry';
import {
  deriveStatus,
  summarizeStatus,
  countUnpushedRules,
  filterByDerivedStatus,
} from '../../src/modules/adapter/status';
import { appendAuditEvent, verifyChain } from '../../src/modules/storage/audit';
import { HEARTBEAT_THRESHOLDS_MS } from '../../src/modules/adapter/types';
import { createVersion } from '../../src/modules/storage/versioning';
import { tx } from '../../src/modules/storage/db';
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

describe('registry: registerAdapter', () => {
  it('inserts a row + writes adapter.registered audit', async () => {
    const result = await tx((c) =>
      registerAdapter(
        c,
        {
          vendor: 'vendor-A',
          protocol: 'fhir',
          endpoint: 'http://his.example.com/fhir',
          credentials_ref: '/vault/his-credentials.json',
        },
        { actor: 'info-001' },
      ),
    );
    expect(result.vendor).toBe('vendor-A');
    expect(result.protocol).toBe('fhir');
    expect(result.credentials_ref).toBe('/vault/his-credentials.json'); // 仅引用
    expect(result.status).toBe('offline');
    expect(result.enabled).toBe(true);
    // audit 写入
    const audit = await withClient((c) =>
      c.query<{ action: string; payload: any }>(
        `SELECT action, payload FROM audit_event ORDER BY id DESC LIMIT 1`,
      ),
    );
    expect(audit.rows[0]!.action).toBe('adapter.registered');
    expect(audit.rows[0]!.payload.vendor).toBe('vendor-A');
  });

  it('rejects invalid input (empty vendor, bad protocol, non-http endpoint)', async () => {
    await expect(
      tx((c) =>
        registerAdapter(
          c,
          { vendor: '', protocol: 'fhir', endpoint: 'http://x.example' },
          { actor: 'info' },
        ),
      ),
    ).rejects.toThrow(/invalid adapter registration/);
    await expect(
      tx((c) =>
        registerAdapter(
          c,
          { vendor: 'v', protocol: 'mongodb' as any, endpoint: 'http://x.example' },
          { actor: 'info' },
        ),
      ),
    ).rejects.toThrow(/invalid adapter registration/);
    await expect(
      tx((c) =>
        registerAdapter(
          c,
          { vendor: 'v', protocol: 'fhir', endpoint: 'ftp://x.example' },
          { actor: 'info' },
        ),
      ),
    ).rejects.toThrow(/invalid adapter registration/);
  });

  it('rejects duplicate (vendor, protocol, endpoint)', async () => {
    await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'vendor-X', protocol: 'fhir', endpoint: 'http://dup.example/fhir' },
        { actor: 'info' },
      ),
    );
    await expect(
      tx((c) =>
        registerAdapter(
          c,
          { vendor: 'vendor-X', protocol: 'fhir', endpoint: 'http://dup.example/fhir' },
          { actor: 'info' },
        ),
      ),
    ).rejects.toThrow();
  });
});

describe('registry: heartbeat', () => {
  it('refreshes last_heartbeat + writes audit + records last_pulled_version', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'vendor-H', protocol: 'fhir', endpoint: 'http://h.example' },
        { actor: 'info' },
      ),
    );
    const hb = await tx((c) =>
      heartbeat(
        c,
        a.id,
        { last_pulled_version: 'abc123', meta: { note: 'test' } },
        { actor: 'mock-adapter' },
      ),
    );
    expect(hb?.last_heartbeat).not.toBeNull();
    expect(hb?.last_pulled_version).toBe('abc123');
    const audit = await withClient((c) =>
      c.query<{ action: string; payload: any }>(
        `SELECT action, payload FROM audit_event WHERE action = 'adapter.heartbeat'`,
      ),
    );
    expect(audit.rows.length).toBe(1);
    expect(audit.rows[0]!.payload.adapter_id).toBe(a.id);
  });

  it('returns null for unknown id and rejects heartbeat on disabled adapter', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'vendor-D', protocol: 'proprietary', endpoint: 'http://d.example' },
        { actor: 'info' },
      ),
    );
    const notFound = await tx((c) =>
      heartbeat(
        c,
        '00000000-0000-0000-0000-000000000000',
        {},
        { actor: 'x' },
      ),
    );
    expect(notFound).toBeNull();
    // 禁用后心跳失败
    await tx((c) => setEnabled(c, a.id, false, { actor: 'info' }));
    await expect(
      tx((c) => heartbeat(c, a.id, {}, { actor: 'x' })),
    ).rejects.toThrow(/disabled/);
  });
});

describe('registry: list/get/delete', () => {
  it('lists adapters filtered by protocol/enabled', async () => {
    await tx((c) =>
      registerAdapter(c, { vendor: 'A', protocol: 'fhir', endpoint: 'http://a.example' }, { actor: 'info' }),
    );
    await tx((c) =>
      registerAdapter(c, { vendor: 'B', protocol: 'proprietary', endpoint: 'http://b.example' }, { actor: 'info' }),
    );
    await tx((c) =>
      registerAdapter(c, { vendor: 'C', protocol: 'fhir', endpoint: 'http://c.example', enabled: false }, { actor: 'info' }),
    );

    const all = await withClient((c) => listAdapters(c, {}));
    expect(all.length).toBe(3);

    const fhirOnly = await withClient((c) => listAdapters(c, { protocol: 'fhir' }));
    expect(fhirOnly.length).toBe(2);
    expect(fhirOnly.every((r) => r.protocol === 'fhir')).toBe(true);

    const enabledOnly = await withClient((c) => listAdapters(c, { enabled: true }));
    expect(enabledOnly.length).toBe(2);
  });

  it('getAdapter returns single row; deleteAdapter removes and writes audit', async () => {
    const a = await tx((c) =>
      registerAdapter(
        c,
        { vendor: 'A', protocol: 'fhir', endpoint: 'http://g.example' },
        { actor: 'info' },
      ),
    );
    const got = await withClient((c) => getAdapter(c, a.id));
    expect(got?.id).toBe(a.id);
    const ok = await tx((c) => deleteAdapter(c, a.id, { actor: 'info' }));
    expect(ok).toBe(true);
    const after = await withClient((c) => getAdapter(c, a.id));
    expect(after).toBeNull();
    // 注销审计
    const audit = await withClient((c) =>
      c.query<{ action: string; payload: any }>(
        `SELECT action, payload FROM audit_event WHERE action = 'adapter.offline'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
    expect(audit.rows[0]!.payload.reason).toBe('unregistered');
  });
});

describe('status: deriveStatus', () => {
  const now = new Date('2026-06-29T10:00:00.000Z');
  it('disabled when enabled=false', () => {
    expect(deriveStatus({ enabled: false, last_heartbeat: now.toISOString() }, now)).toBe('disabled');
  });
  it('offline when last_heartbeat is null', () => {
    expect(deriveStatus({ enabled: true, last_heartbeat: null }, now)).toBe('offline');
  });
  it('online within 5 minutes', () => {
    const last = new Date(now.getTime() - 60_000).toISOString();
    expect(deriveStatus({ enabled: true, last_heartbeat: last }, now)).toBe('online');
  });
  it('degraded between 5 and 30 minutes', () => {
    const last = new Date(now.getTime() - 10 * 60_000).toISOString();
    expect(deriveStatus({ enabled: true, last_heartbeat: last }, now)).toBe('degraded');
  });
  it('offline after 30 minutes', () => {
    const last = new Date(now.getTime() - 60 * 60_000).toISOString();
    expect(deriveStatus({ enabled: true, last_heartbeat: last }, now)).toBe('offline');
  });
  it('thresholds match constants', () => {
    expect(HEARTBEAT_THRESHOLDS_MS.ONLINE).toBe(5 * 60_000);
    expect(HEARTBEAT_THRESHOLDS_MS.DEGRADED).toBe(30 * 60_000);
  });
});

describe('status: summarizeStatus + countUnpushedRules', () => {
  it('aggregates counts by derived status + protocol', async () => {
    const now = new Date();
    const t = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();
    const rows = await withClient(async (c) => {
      const a = await registerAdapter(
        c,
        { vendor: 'A', protocol: 'fhir', endpoint: 'http://a.example' },
        { actor: 'info' },
      );
      await heartbeat(c, a.id, {}, { actor: 'mock' }); // online
      const b = await registerAdapter(
        c,
        { vendor: 'B', protocol: 'proprietary', endpoint: 'http://b.example' },
        { actor: 'info' },
      );
      await setEnabled(c, b.id, false, { actor: 'info' });
      // 手动覆盖 last_heartbeat 模拟 degraded
      await c.query(`UPDATE adapter_registration SET last_heartbeat = $1 WHERE id = $2`, [t(10), a.id]);
      const rowsAll = await listAdapters(c, {});
      return rowsAll;
    });
    const summary = await withClient((c) => summarizeStatus(c, rows, now));
    expect(summary.total).toBe(2);
    expect(summary.disabled).toBe(1);
    // a 的心跳被手动回拨到 10min 前 → degraded；b 是 disabled
    expect(summary.degraded).toBe(1);
    expect(summary.by_protocol.fhir).toBe(1);
    expect(summary.by_protocol.proprietary).toBe(1);
  });

  it('countUnpushedRules returns 0 when no active rules', async () => {
    const a = await tx((c) =>
      registerAdapter(c, { vendor: 'X', protocol: 'fhir', endpoint: 'http://x.example' }, { actor: 'info' }),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, rows));
    expect(unpushed).toBe(0);
  });

  it('countUnpushedRules counts rules not pulled by any online adapter', async () => {
    // 1. 创建 rule_definition + active version + active_pointer
    const rd = await withClient((c) =>
      c.query<{ id: string }>(
        `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id`,
        ['r1', 'dose_limit', 'block'],
      ),
    );
    const ruleId = rd.rows[0]!.id;
    const v = await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { name: 'r1', category: 'dose_limit', severity: 'block' },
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
    // 2. 注册 + 心跳一个 online adapter，但不 last_pulled_version
    const a = await tx((c) =>
      registerAdapter(c, { vendor: 'Y', protocol: 'fhir', endpoint: 'http://y.example' }, { actor: 'info' }),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const rows = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, rows));
    expect(unpushed).toBe(1);
  });
});

describe('status: filterByDerivedStatus', () => {
  it('filters by derived status', () => {
    const now = new Date();
    const rows = [
      { enabled: true, last_heartbeat: new Date(now.getTime() - 60_000).toISOString() } as any,
      { enabled: true, last_heartbeat: new Date(now.getTime() - 60 * 60_000).toISOString() } as any,
      { enabled: false, last_heartbeat: new Date(now.getTime() - 60_000).toISOString() } as any,
    ];
    expect(filterByDerivedStatus(rows, 'online', now).length).toBe(1);
    expect(filterByDerivedStatus(rows, 'offline', now).length).toBe(1);
    expect(filterByDerivedStatus(rows, 'disabled', now).length).toBe(1);
  });
});

describe('audit chain integrity', () => {
  it('audit chain stays consistent after adapter operations', async () => {
    const a = await tx((c) =>
      registerAdapter(c, { vendor: 'Z', protocol: 'fhir', endpoint: 'http://z.example' }, { actor: 'info' }),
    );
    await tx((c) => heartbeat(c, a.id, {}, { actor: 'mock' }));
    const r = await withClient((c) => verifyChain(c));
    expect(r.ok).toBe(true);
    expect(r.total).toBeGreaterThanOrEqual(2);
    // 显式 appendAuditEvent 也能追加
    await withClient((c) =>
      appendAuditEvent(c, {
        actor: 'test',
        action: 'adapter.heartbeat',
        payload: { extra: true },
      }),
    );
    const r2 = await withClient((c) => verifyChain(c));
    expect(r2.ok).toBe(true);
  });
});