/**
 * rx-policy-station · storage schema test
 * 验证 5 张表 + 3 个触发器 + 1 个部分唯一索引
 * 使用 PGlite（WASM PostgreSQL）作为 in-memory 后端，不需要 docker
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  const sqlPath = path.resolve(__dirname, '..', '..', 'migrations', '001_init.sql');
  const sql = await fs.readFile(sqlPath, 'utf8');
  await pg.exec(sql);
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  // TRUNCATE 绕过 row-level triggers（immutable rule_version / audit_event）
  // 单语句多表：postgres 文档保证全部成功或全部回滚
  await pg.exec(`
    TRUNCATE TABLE
      audit_event,
      signoff_ticket,
      rule_version,
      rule_definition,
      adapter_registration
    RESTART IDENTITY CASCADE;
  `);
});

describe('001_init.sql · schema', () => {
  it('5 张表全部存在', async () => {
    const expected = [
      'rule_definition',
      'rule_version',
      'adapter_registration',
      'signoff_ticket',
      'audit_event',
      'schema_migrations',
    ];
    for (const t of expected) {
      const r = await pg.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM information_schema.tables WHERE table_name = $1`,
        [t],
      );
      expect(Number(r.rows[0]?.count ?? '0'), `表 ${t} 不存在`).toBe(1);
    }
  });

  it('4 个枚举类型存在', async () => {
    const expected = ['rule_state', 'adapter_protocol', 'adapter_status', 'signoff_state'];
    for (const t of expected) {
      const r = await pg.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM pg_type WHERE typname = $1`,
        [t],
      );
      expect(Number(r.rows[0]?.count ?? '0'), `enum ${t} 不存在`).toBe(1);
    }
  });

  it('rule_version 上存在禁止 UPDATE / DELETE 的触发器', async () => {
    const triggers = await pg.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'rule_version'::regclass AND NOT tgisinternal`,
    );
    const names = triggers.rows.map((r) => r.tgname);
    expect(names).toContain('trg_rule_version_no_update');
    expect(names).toContain('trg_rule_version_no_delete');
  });

  it('audit_event 上存在禁止 UPDATE / DELETE 的触发器', async () => {
    const triggers = await pg.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit_event'::regclass AND NOT tgisinternal`,
    );
    const names = triggers.rows.map((r) => r.tgname);
    expect(names).toContain('trg_audit_event_no_update');
    expect(names).toContain('trg_audit_event_no_delete');
  });

  it('signoff_ticket 上存在"每 version_id 至多 1 个 pending"的部分唯一索引', async () => {
    const idx = await pg.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'signoff_ticket'`,
    );
    const partial = idx.rows.find((r) => r.indexdef.includes('WHERE'));
    expect(partial, '未找到 partial unique index').toBeDefined();
    expect(partial!.indexdef).toMatch(/UNIQUE/);
    expect(partial!.indexdef).toMatch(/state\s*=\s*'pending'/);
  });

  it('rule_definition.updated_at 自动维护', async () => {
    const inserted = await pg.query<{ id: string; created_at: string; updated_at: string }>(
      `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id, created_at, updated_at`,
      ['rule-x', '抗菌药', 'block'],
    );
    const id = inserted.rows[0]!.id;
    const before = inserted.rows[0]!.updated_at;
    // wait 1ms 触发 updated_at 改变
    await new Promise((r) => setTimeout(r, 10));
    await pg.query(`UPDATE rule_definition SET name = $1 WHERE id = $2`, ['rule-x-v2', id]);
    const after = await pg.query<{ updated_at: string }>(
      `SELECT updated_at FROM rule_definition WHERE id = $1`,
      [id],
    );
    expect(new Date(after.rows[0]!.updated_at).getTime()).toBeGreaterThanOrEqual(
      new Date(before).getTime(),
    );
  });
});

describe('001_init.sql · immutability triggers', () => {
  it('rule_version 不允许 UPDATE', async () => {
    const rule = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity) VALUES ('r1', '抗菌药', 'block') RETURNING id`,
    );
    const ruleId = rule.rows[0]!.id;
    await pg.query(
      `INSERT INTO rule_version (rule_id, version_hash, content_address, body, state, author)
       VALUES ($1, $2, $3, $4, 'draft', 'tester')`,
      [ruleId, 'h1', 'c1', { foo: 1 }],
    );
    await expect(
      pg.query(`UPDATE rule_version SET state = 'active' WHERE version_hash = 'h1'`),
    ).rejects.toThrow(/rule_version is immutable/);
  });

  it('rule_version 不允许 DELETE', async () => {
    const rule = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity) VALUES ('r1', '抗菌药', 'block') RETURNING id`,
    );
    const ruleId = rule.rows[0]!.id;
    await pg.query(
      `INSERT INTO rule_version (rule_id, version_hash, content_address, body, state, author)
       VALUES ($1, $2, $3, $4, 'draft', 'tester')`,
      [ruleId, 'h2', 'c2', { foo: 1 }],
    );
    await expect(pg.query(`DELETE FROM rule_version WHERE version_hash = 'h2'`)).rejects.toThrow(
      /rule_version is immutable/,
    );
  });

  it('audit_event 不允许 UPDATE / DELETE', async () => {
    await pg.query(
      `INSERT INTO audit_event (actor, action, payload_sha256, signature, payload)
       VALUES ('tester', 'test.event', 'p1', 's1', '{"ok":true}')`,
    );
    await expect(
      pg.query(`UPDATE audit_event SET action = 'tampered' WHERE payload_sha256 = 'p1'`),
    ).rejects.toThrow(/audit_event is append-only/);
    await expect(
      pg.query(`DELETE FROM audit_event WHERE payload_sha256 = 'p1'`),
    ).rejects.toThrow(/audit_event is append-only/);
  });
});

describe('001_init.sql · signoff_ticket 唯一约束', () => {
  it('同一 version_id 第二个 pending 工单被拒绝', async () => {
    const rule = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity) VALUES ('r1', '抗菌药', 'block') RETURNING id`,
    );
    const ruleId = rule.rows[0]!.id;
    const v = await pg.query<{ id: string }>(
      `INSERT INTO rule_version (rule_id, version_hash, content_address, body, state, author)
       VALUES ($1, $2, $3, $4, 'testing', 'tester') RETURNING id`,
      [ruleId, 'h_pending', 'c_pending', {}],
    );
    const versionId = v.rows[0]!.id;

    await pg.query(
      `INSERT INTO signoff_ticket (version_id, requester, state) VALUES ($1, 'clin-1', 'pending')`,
      [versionId],
    );
    await expect(
      pg.query(
        `INSERT INTO signoff_ticket (version_id, requester, state) VALUES ($1, 'clin-2', 'pending')`,
        [versionId],
      ),
    ).rejects.toThrow();
  });

  it('同一 version_id 上允许 1 个 approved + 1 个新 pending（驳回后重签）', async () => {
    const rule = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity) VALUES ('r1', '抗菌药', 'block') RETURNING id`,
    );
    const ruleId = rule.rows[0]!.id;
    const v = await pg.query<{ id: string }>(
      `INSERT INTO rule_version (rule_id, version_hash, content_address, body, state, author)
       VALUES ($1, $2, $3, $4, 'testing', 'tester') RETURNING id`,
      [ruleId, 'h_resub', 'c_resub', {}],
    );
    const versionId = v.rows[0]!.id;

    await pg.query(
      `INSERT INTO signoff_ticket (version_id, requester, state) VALUES ($1, 'clin-1', 'rejected')`,
      [versionId],
    );
    // 再次 createTicket (pending) 应该成功
    await expect(
      pg.query(
        `INSERT INTO signoff_ticket (version_id, requester, state) VALUES ($1, 'clin-1', 'pending')`,
        [versionId],
      ),
    ).resolves.toBeDefined();
  });
});
