/**
 * rx-policy-station · storage versioning test
 * 验证 task 4：内容寻址 + 不可变版本提交 + 父指针链表 + 审计链锚定
 *
 * 使用 PGlite（WASM PostgreSQL）作为 in-memory 后端，不需要 docker。
 * 覆盖：
 *  1. canonicalize 一致性：key 顺序、空字段剔除、嵌套对象排序
 *  2. contentAddress 稳定性：同语义输入必产生同 hash
 *  3. createVersion 基本链路：返回 version_hash + 同步追加 audit_event
 *  4. createVersion 不可变：UPDATE / DELETE 应被 DB 触发器拒绝
 *  5. 父指针链表：parent_hashes 数组写入正确；新版本自动取当前 active 作为父
 *  6. 审计链连续：连续 createVersion 后 verifyChain() ok
 *  7. 幂等：同 (rule_id, body) 再调 createVersion 命中已有记录
 *  8. 性能 smoke：连续 100 次 createVersion < 1s
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  canonicalize,
  canonicalizeToString,
  contentAddress,
  sha256Hex,
} from '@rxps/shared';
import { appendAuditEvent, verifyChain } from '../../src/modules/storage/audit';
import {
  createVersion,
  getVersion,
  listVersions,
  getActiveVersion,
} from '../../src/modules/storage/versioning';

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
  // TRUNCATE 绕过 row-level triggers；先关触发器，清完再开
  await pg.exec(`
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_delete;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_delete;
  `);
  await pg.exec(`
    TRUNCATE TABLE
      audit_event,
      signoff_ticket,
      rule_version,
      rule_definition,
      adapter_registration
    RESTART IDENTITY CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_delete;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_delete;
  `);
});

/** helper: 创建一个 rule_definition 行 */
async function makeRule(name = 'rule-a', category = '抗菌药', severity = 'block') {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity) VALUES ($1, $2, $3) RETURNING id`,
    [name, category, severity],
  );
  return r.rows[0]!.id;
}

describe('canonicalize / contentAddress', () => {
  it('key 顺序不影响规范化输出', () => {
    const a = canonicalize({ b: 2, a: 1, c: 3 });
    const b = canonicalize({ c: 3, a: 1, b: 2 });
    expect(canonicalizeToString(a)).toBe(canonicalizeToString(b));
  });

  it('null / undefined / 空字符串 / 空数组 / 空对象 被剔除', () => {
    const input = {
      a: 1,
      b: null,
      c: undefined,
      d: '',
      e: [],
      f: {},
      g: 'keep',
    };
    const out = canonicalize(input);
    expect(out).toEqual({ a: 1, g: 'keep' });
  });

  it('嵌套对象递归排序 + 剔除空', () => {
    const a = canonicalize({ z: { y: 1, x: 2 }, a: null });
    expect(a).toEqual({ z: { x: 2, y: 1 } });
  });

  it('数组保持原序（按位置语义）', () => {
    const a = canonicalize([3, 1, 2]);
    expect(a).toEqual([3, 1, 2]);
  });

  it('contentAddress 同输入必同 hash（64 hex）', () => {
    const body = { foo: 'bar', n: 1, list: [1, 2, 3] };
    const h1 = contentAddress(body);
    const h2 = contentAddress({ list: [1, 2, 3], n: 1, foo: 'bar' });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('contentAddress 字段值不同必不同 hash', () => {
    expect(contentAddress({ a: 1 })).not.toBe(contentAddress({ a: 2 }));
  });

  it('sha256Hex 对字符串稳定', () => {
    expect(sha256Hex('hello')).toBe(sha256Hex('hello'));
    expect(sha256Hex('hello')).not.toBe(sha256Hex('world'));
  });
});

describe('createVersion / getVersion / listVersions / getActiveVersion', () => {
  it('createVersion 返回 version_hash + 同步追加 audit_event', async () => {
    const ruleId = await makeRule();
    const res = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: { name: 'v1', dose_limit: 500 },
      author: 'clin-001',
      message: 'initial',
    });
    expect(res.version_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.content_address).toMatch(/^[0-9a-f]{64}$/);
    expect(res.state).toBe('draft');
    expect(res.parent_hashes).toEqual([]);
    expect(res.idempotent_hit).toBe(false);
    expect(res.audit_event_id).toBeTypeOf('number');

    // 1 条 audit_event，actor=clin-001, action=rule.version.created
    const audits = await pg.query<{ actor: string; action: string; version_hash: string }>(
      `SELECT actor, action, version_hash FROM audit_event`,
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      actor: 'clin-001',
      action: 'rule.version.created',
      version_hash: res.version_hash,
    });
  });

  it('getVersion 能取回同一行', async () => {
    const ruleId = await makeRule();
    const created = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: { x: 1 },
      author: 'clin-001',
    });
    const got = await getVersion(pg as unknown as import('pg').PoolClient, created.version_hash);
    expect(got).not.toBeNull();
    expect(got!.body).toEqual({ x: 1 });
    expect(got!.rule_id).toBe(ruleId);
    expect(got!.state).toBe('draft');
  });

  it('listVersions 按时间倒序', async () => {
    const ruleId = await makeRule();
    const v1 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin',
    });
    await new Promise((r) => setTimeout(r, 5));
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin',
    });
    const list = await listVersions(pg as unknown as import('pg').PoolClient, ruleId);
    expect(list.map((x) => x.version_hash)).toEqual([v2.version_hash, v1.version_hash]);
  });

  it('父指针链表：新版本自动取当前 active 作为父', async () => {
    const ruleId = await makeRule();
    // v1 显式 active
    const v1 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin', state: 'active',
    });
    // v2 不传 parent_hashes，应自动 parent=[v1]
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin',
    });
    expect(v2.parent_hashes).toEqual([v1.version_hash]);
    // v3 显式传 parent_hashes=[v1, v2] 模拟 merge
    const v3 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 3 }, author: 'clin',
      parent_hashes: [v1.version_hash, v2.version_hash],
    });
    // 设计上 parent_hashes 会按字典序排序以保证 hash 确定性
    const sortedParents = [v1.version_hash, v2.version_hash].sort();
    expect(v3.parent_hashes).toEqual(sortedParents);
    // 同样的 parent 集合无论入参顺序如何，结果应一致（幂等）
    const v3b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 3 }, author: 'clin',
      parent_hashes: [v2.version_hash, v1.version_hash],
    });
    expect(v3b.version_hash).toBe(v3.version_hash);
  });

  it('getActiveVersion 仅返回 state=active 的版本', async () => {
    const ruleId = await makeRule();
    const v1 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin', state: 'active',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin', state: 'testing',
    });
    const active = await getActiveVersion(pg as unknown as import('pg').PoolClient, ruleId);
    expect(active).not.toBeNull();
    expect(active!.version_hash).toBe(v1.version_hash);
    expect(active!.state).toBe('active');
    // sanity: v2 不应被 getActiveVersion 命中
    expect(v2.version_hash).not.toBe(v1.version_hash);
  });

  it('幂等：同 (rule_id, body+parent+author+message+state) 二次提交命中已存在', async () => {
    const ruleId = await makeRule();
    const first = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin', message: 'init',
    });
    const second = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin', message: 'init',
    });
    expect(second.version_hash).toBe(first.version_hash);
    expect(second.idempotent_hit).toBe(true);
    // 不应追加新 audit_event
    const c = await pg.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM audit_event`);
    expect(Number(c.rows[0]!.c)).toBe(1);
  });

  it('createVersion 不可变：UPDATE 被触发器拒绝', async () => {
    const ruleId = await makeRule();
    const v = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin',
    });
    await expect(
      pg.query(`UPDATE rule_version SET state = 'active' WHERE version_hash = $1`, [v.version_hash]),
    ).rejects.toThrow(/rule_version is immutable/);
  });

  it('createVersion 不可变：DELETE 被触发器拒绝', async () => {
    const ruleId = await makeRule();
    const v = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin',
    });
    await expect(
      pg.query(`DELETE FROM rule_version WHERE version_hash = $1`, [v.version_hash]),
    ).rejects.toThrow(/rule_version is immutable/);
  });
});

describe('audit chain 连续性', () => {
  it('连续 createVersion 后 verifyChain 应 ok', async () => {
    const ruleId = await makeRule();
    for (let i = 0; i < 5; i++) {
      await createVersion(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, body: { n: i }, author: 'clin', message: `step ${i}`,
      });
    }
    const v = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(v.ok).toBe(true);
    expect(v.total).toBe(5);
  });

  it('空链 verifyChain 仍 ok（total=0）', async () => {
    const v = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(v).toEqual({ ok: true, total: 0 });
  });

  it('手工篡改 audit_event 的 prev_hash 后 verifyChain 应失败', async () => {
    const ruleId = await makeRule();
    await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin',
    });
    await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin',
    });
    // 攻击者拿到 DB 写权限但无 HMAC secret：改 prev_hash + signature（绕过 trigger）
    await pg.exec(`ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update`);
    await pg.query(
      `UPDATE audit_event SET prev_hash = '0000000000000000000000000000000000000000000000000000000000000000' WHERE id = 2`,
    );
    await pg.exec(`ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update`);

    const v = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(v.ok).toBe(false);
    expect(v.first_bad_id).toBe(2);
  });

  it('签名使用错误 secret 时 verifyChain 应失败', async () => {
    const ruleId = await makeRule();
    await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 1 }, author: 'clin',
    });
    const v = await verifyChain(pg as unknown as import('pg').PoolClient, {
      secret: 'wrong-secret',
    });
    expect(v.ok).toBe(false);
    expect(v.first_bad_id).toBe(1);
  });

  it('appendAuditEvent 单次调用：prev_hash 正确链上', async () => {
    // 直接调 appendAuditEvent 3 次，验证 prev_hash 指针连续
    const r1 = await appendAuditEvent(pg as unknown as import('pg').PoolClient, {
      actor: 'a', action: 'test.e1', payload: { k: 1 },
    });
    const r2 = await appendAuditEvent(pg as unknown as import('pg').PoolClient, {
      actor: 'b', action: 'test.e2', payload: { k: 2 },
    });
    const r3 = await appendAuditEvent(pg as unknown as import('pg').PoolClient, {
      actor: 'c', action: 'test.e3', payload: { k: 3 },
    });
    expect(r1.prev_hash).toBeNull();
    expect(r2.prev_hash).toBe(r1.payload_sha256);
    expect(r3.prev_hash).toBe(r2.payload_sha256);
  });
});

describe('性能 smoke', () => {
  it('连续 createVersion 100 次 < 1s', async () => {
    const ruleId = await makeRule('perf-rule');
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      await createVersion(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, body: { n: i, marker: 'perf' }, author: 'perf-tester', message: `step ${i}`,
      });
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(1000);
  });
});
