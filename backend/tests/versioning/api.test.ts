/**
 * rx-policy-station · versioning API test (task 5)
 *
 * 覆盖：
 *   1. deepDiff 字段级 diff（added / removed / changed / 嵌套 / 数组 / 顺序无关）
 *   2. createBranch / listBranches / getBranchHead / advanceBranch / deleteBranch
 *   3. createTag / listTags / getTag / 同 name 拒绝
 *   4. mergeVersions：no-conflict 落盘 / conflict 返回 conflicts[] / 同 hash noop / 跨 rule 拒绝
 *   5. rollbackTo：创建新 version + 更新 active pointer + audit / no-op 情形 / 跨 rule 拒绝
 *   6. Fastify 路由 /v1/versioning/{branch,tag,diff,merge,rollback,active} 端到端
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import { deepDiff } from '../../src/modules/versioning/diff';
import {
  createBranch,
  listBranches,
  getBranchHead,
  advanceBranch,
  deleteBranch,
} from '../../src/modules/versioning/branch';
import {
  createTag,
  listTags,
  getTag,
  TagExistsError,
} from '../../src/modules/versioning/tag';
import { mergeVersions, unionBodies } from '../../src/modules/versioning/merge';
import { rollbackTo, getOperationalActive } from '../../src/modules/versioning/rollback';
import {
  createVersion,
  getVersion,
  getActiveVersion,
} from '../../src/modules/storage/versioning';
import { verifyChain } from '../../src/modules/storage/audit';
import { registerVersioningRoutes } from '../../src/routes/versioning';

let pg: PGlite;
let app: FastifyInstance;

beforeAll(async () => {
  pg = new PGlite();
  // 加载两个迁移（001 + 002）
  const m1 = path.resolve(__dirname, '..', '..', 'migrations', '001_init.sql');
  const m2 = path.resolve(__dirname, '..', '..', 'migrations', '002_branch_tag.sql');
  await pg.exec(await fs.readFile(m1, 'utf8'));
  await pg.exec(await fs.readFile(m2, 'utf8'));

  // 用 PGlite 替换默认 pool（通过 setPoolOverride 注入，绕过 DATABASE_URL 与 pg Pool）
  const dbMod = await import('../../src/modules/storage/db');
  dbMod.setPoolOverride(pg as any);
});

afterAll(async () => {
  if (app) await app.close();
  await pg.close();
});

beforeEach(async () => {
  // 关闭 append-only / immutable 触发器，TRUNCATE，重开
  await pg.exec(`
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_delete;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_delete;
  `);
  await pg.exec(`
    TRUNCATE TABLE
      rule_active_pointer,
      rule_tag,
      rule_branch,
      audit_event,
      signoff_ticket,
      rule_version,
      rule_definition,
      adapter_registration,
      schema_migrations
    RESTART IDENTITY CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_delete;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_delete;
  `);
});

/** 创建一个 rule_definition + 一个 initial version（state=active） */
async function makeRuleWithActiveVersion(
  name: string,
  body: Record<string, unknown>,
  author = 'clin-001',
) {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity) VALUES ($1, 'special_population', 'block') RETURNING id`,
    [name],
  );
  const ruleId = r.rows[0]!.id;
  const v = await createVersion(pg as unknown as import('pg').PoolClient, {
    rule_id: ruleId,
    body,
    author,
    state: 'active',
  });
  return { ruleId, versionHash: v.version_hash };
}

// =============================================================================
// 1. deepDiff
// =============================================================================
describe('deepDiff', () => {
  it('空对空：total=0', () => {
    expect(deepDiff({}, {}).total).toBe(0);
  });

  it('added 字段被识别', () => {
    const r = deepDiff({ a: 1 }, { a: 1, b: 2 });
    expect(r.added.map((x) => x.path)).toEqual(['b']);
    expect(r.changed).toHaveLength(0);
    expect(r.removed).toHaveLength(0);
  });

  it('removed 字段被识别', () => {
    const r = deepDiff({ a: 1, b: 2 }, { a: 1 });
    expect(r.removed.map((x) => x.path)).toEqual(['b']);
  });

  it('changed 字段被识别', () => {
    const r = deepDiff({ a: 1 }, { a: 2 });
    expect(r.changed).toHaveLength(1);
    expect(r.changed[0]?.path).toBe('a');
    expect(r.changed[0]?.from).toBe(1);
    expect(r.changed[0]?.to).toBe(2);
  });

  it('嵌套对象递归', () => {
    const r = deepDiff(
      { when: { drug: 'cefoperazone', level: 'B' } },
      { when: { drug: 'cefoperazone', level: 'C' } },
    );
    expect(r.changed.map((x) => x.path)).toEqual(['when.level']);
  });

  it('数组按 index 比较', () => {
    const r = deepDiff(
      { list: [1, 2, 3] },
      { list: [1, 9, 3] },
    );
    expect(r.changed.map((x) => x.path)).toEqual(['list[1]']);
  });

  it('数组长度变化：尾部 added/removed', () => {
    const r = deepDiff(
      { list: [1, 2] },
      { list: [1, 2, 3] },
    );
    expect(r.added.map((x) => x.path)).toEqual(['list[2]']);
  });

  it('键顺序不影响 diff 结果（path 用字典序）', () => {
    const a = { b: 2, a: 1 };
    const b = { a: 1, b: 3 };
    const r = deepDiff(a, b);
    expect(r.changed.map((x) => x.path)).toEqual(['b']);
  });

  it('null vs undefined 视为 removed+added', () => {
    // canonicalize 把 undefined 当 null 剔除，deepDiff 也按 null 处理
    const r = deepDiff({ a: null }, {});
    expect(r.removed.map((x) => x.path)).toEqual(['a']);
  });
});

// =============================================================================
// 2. branch
// =============================================================================
describe('branch', () => {
  it('createBranch / listBranches / getBranchHead', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('branch-rule', { n: 1 });
    const created = await createBranch(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      name: 'main',
      version_hash: versionHash,
      created_by: 'clin',
    });
    expect(created.name).toBe('main');
    expect(created.version_hash).toBe(versionHash);

    const list = await listBranches(pg as unknown as import('pg').PoolClient, ruleId);
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe('main');

    const head = await getBranchHead(pg as unknown as import('pg').PoolClient, ruleId, 'main');
    expect(head?.version_hash).toBe(versionHash);
  });

  it('同 name 二次创建报错（除非 force）', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('dup-branch', { n: 1 });
    await createBranch(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin',
    });
    await expect(
      createBranch(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin',
      }),
    ).rejects.toThrow();

    // force=true 允许覆盖
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin', parent_hashes: [versionHash],
    });
    const overwritten = await createBranch(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'main', version_hash: v2.version_hash, created_by: 'clin', force: true,
    });
    expect(overwritten.version_hash).toBe(v2.version_hash);
  });

  it('advanceBranch 推进 head', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('adv-branch', { n: 1 });
    await createBranch(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'dev', version_hash: versionHash, created_by: 'clin',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin', parent_hashes: [versionHash],
    });
    const advanced = await advanceBranch(pg as unknown as import('pg').PoolClient, ruleId, 'dev', v2.version_hash);
    expect(advanced?.version_hash).toBe(v2.version_hash);
  });

  it('deleteBranch 仅删指针，不影响 rule_version', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('del-branch', { n: 1 });
    await createBranch(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'tmp', version_hash: versionHash, created_by: 'clin',
    });
    const before = await listBranches(pg as unknown as import('pg').PoolClient, ruleId);
    expect(before).toHaveLength(1);
    const ok = await deleteBranch(pg as unknown as import('pg').PoolClient, ruleId, 'tmp');
    expect(ok).toBe(true);
    const after = await listBranches(pg as unknown as import('pg').PoolClient, ruleId);
    expect(after).toHaveLength(0);
    // rule_version 仍存在
    const v = await getVersion(pg as unknown as import('pg').PoolClient, versionHash);
    expect(v).not.toBeNull();
  });

  it('非法 branch name 被拒绝（特殊字符）', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('invalid-name', { n: 1 });
    await expect(
      createBranch(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, name: 'has space', version_hash: versionHash, created_by: 'clin',
      }),
    ).rejects.toThrow(/branch name/);
  });
});

// =============================================================================
// 3. tag
// =============================================================================
describe('tag', () => {
  it('createTag / listTags / getTag', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('tag-rule', { n: 1 });
    const created = await createTag(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'v1.0.0', version_hash: versionHash, created_by: 'clin',
    });
    expect(created.is_immutable).toBe(true);
    expect(created.version_hash).toBe(versionHash);

    const list = await listTags(pg as unknown as import('pg').PoolClient, ruleId);
    expect(list).toHaveLength(1);

    const got = await getTag(pg as unknown as import('pg').PoolClient, ruleId, 'v1.0.0');
    expect(got?.version_hash).toBe(versionHash);
  });

  it('同 name 二次创建抛 TagExistsError', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('dup-tag', { n: 1 });
    await createTag(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, name: 'v1', version_hash: versionHash, created_by: 'clin',
    });
    await expect(
      createTag(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, name: 'v1', version_hash: versionHash, created_by: 'clin',
      }),
    ).rejects.toBeInstanceOf(TagExistsError);
  });

  it('非法 tag name 被拒绝', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('bad-tag', { n: 1 });
    await expect(
      createTag(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId, name: 'v 1', version_hash: versionHash, created_by: 'clin',
      }),
    ).rejects.toThrow(/tag name/);
  });
});

// =============================================================================
// 4. merge
// =============================================================================
describe('unionBodies / mergeVersions', () => {
  it('unionBodies 简单 union，无冲突', () => {
    const { merged, conflicts } = unionBodies(
      { a: 1, b: 2 },
      { b: 2, c: 3 },
    );
    expect(merged).toEqual({ a: 1, b: 2, c: 3 });
    expect(conflicts).toHaveLength(0);
  });

  it('unionBodies 同 key 异 value 视作冲突', () => {
    const { conflicts } = unionBodies({ a: 1 }, { a: 2 });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.path).toBe('a');
  });

  it('mergeVersions 无冲突 → 落盘新 version + audit', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('merge-ok', {
      when: { drug: 'cefoperazone' },
      severity: 'block',
      message_template: '禁用头孢',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: {
        when: { drug: 'cefoperazone' },
        severity: 'block',
        message_template: '禁用头孢',
        target_departments: ['icu'], // 新增字段
      },
      author: 'clin',
      parent_hashes: [versionHash],
      state: 'testing',
    });
    const result = await mergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      a_hash: versionHash,
      b_hash: v2.version_hash,
      author: 'clin-merge',
      message: 'merge v1 + v2',
    });
    expect(result.ok).toBe(true);
    expect(result.conflicts).toHaveLength(0);
    expect(result.merged_body).toMatchObject({
      when: { drug: 'cefoperazone' },
      severity: 'block',
      message_template: '禁用头孢',
      target_departments: ['icu'],
    });
    expect(result.merged_version_hash).toMatch(/^[0-9a-f]{64}$/);
    // 审计链 +1（mergeVersions 内部写一条 rule.merged + createVersion 内部写一条 rule.version.created
    // 因为 skip_audit=false，所以共 2 条；加上之前 createVersion 写过的若干条）
    const chain = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(chain.ok).toBe(true);
  });

  it('mergeVersions 有冲突 → 返回 conflicts[] 不落盘', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('merge-conflict', {
      severity: 'block',
      message_template: '原话',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: { severity: 'warn', message_template: '修改后' }, // 故意改 severity + message_template
      author: 'clin',
      parent_hashes: [versionHash],
      state: 'testing',
    });
    const result = await mergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      a_hash: versionHash,
      b_hash: v2.version_hash,
      author: 'clin-merge',
    });
    expect(result.ok).toBe(false);
    expect(result.conflicts.length).toBeGreaterThanOrEqual(2);
    const paths = result.conflicts.map((c) => c.path).sort();
    expect(paths).toContain('severity');
    expect(paths).toContain('message_template');
    // 不应落盘
    const versions = await pg.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM rule_version WHERE rule_id = $1`,
      [ruleId],
    );
    // 仅 2 条：v1 + v2（merge 没成功）
    expect(Number(versions.rows[0]!.c)).toBe(2);
  });

  it('mergeVersions 同 a_hash/b_hash → noop 直接返回 a_hash', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('merge-noop', { x: 1 });
    const result = await mergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      a_hash: versionHash,
      b_hash: versionHash,
      author: 'clin',
    });
    expect(result.ok).toBe(true);
    expect(result.merged_version_hash).toBe(versionHash);
  });

  it('mergeVersions 跨 rule_id 拒绝', async () => {
    const a = await makeRuleWithActiveVersion('rule-a', { x: 1 });
    const b = await makeRuleWithActiveVersion('rule-b', { y: 2 });
    await expect(
      mergeVersions(pg as unknown as import('pg').PoolClient, {
        rule_id: a.ruleId, // 故意用 a.rule_id 但传 b 的 version
        a_hash: a.versionHash,
        b_hash: b.versionHash,
        author: 'clin',
      }),
    ).rejects.toThrow(/same rule_id/);
  });
});

// =============================================================================
// 5. rollback
// =============================================================================
describe('rollbackTo', () => {
  it('回滚：创建新 version + 改 active pointer + 写 audit', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('rb-rule', {
      dose_limit: 500, label: 'v1',
    });
    // v2：发布一个新版本
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { dose_limit: 1000, label: 'v2' }, author: 'clin', state: 'active', parent_hashes: [v1],
    });
    // 等待 5ms 让 v2 的 created_at 严格大于 v1（PGlite/WASM 下 NOW() 微秒级可能相同）
    await new Promise((r) => setTimeout(r, 5));
    // 把 v2 设为 pointer（模拟发布）
    await pg.query(
      `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
       VALUES ($1, $2, 'publisher', $3)`,
      [ruleId, v2.version_hash, v1],
    );

    // 回滚到 v1
    const result = await rollbackTo(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      target_hash: v1,
      actor: 'info-001',
      message: '紧急回滚到 v1',
    });
    expect(result.target_hash).toBe(v1);
    expect(result.new_version_hash).not.toBe(v1); // 创建了新 version
    expect(result.prev_active_hash).toBe(v2.version_hash);
    expect(result.parent_hashes).toEqual([v2.version_hash]);

    // active pointer 已切换
    const op = await getOperationalActive(pg as unknown as import('pg').PoolClient, ruleId);
    expect(op?.version_hash).toBe(result.new_version_hash);

    // 新 version body 与 v1 一致
    const newRow = await getVersion(pg as unknown as import('pg').PoolClient, result.new_version_hash);
    expect(newRow?.body).toEqual({ dose_limit: 500, label: 'v1' });
    expect(newRow?.state).toBe('active');

    // 审计链 ok
    const chain = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(chain.ok).toBe(true);
  });

  it('回滚到当前 active：no-op + 仍写 audit', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('rb-noop', { x: 1 });
    const result = await rollbackTo(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      target_hash: versionHash,
      actor: 'info-001',
    });
    expect(result.new_version_hash).toBe(versionHash);
    expect(result.prev_active_hash).toBe(versionHash);
  });

  it('回滚：target 不存在报错', async () => {
    const { ruleId } = await makeRuleWithActiveVersion('rb-missing', { x: 1 });
    await expect(
      rollbackTo(pg as unknown as import('pg').PoolClient, {
        rule_id: ruleId,
        target_hash: '0'.repeat(64),
        actor: 'info',
      }),
    ).rejects.toThrow(/not found/);
  });

  it('回滚：target 跨 rule 拒绝', async () => {
    const a = await makeRuleWithActiveVersion('rb-a', { x: 1 });
    const b = await makeRuleWithActiveVersion('rb-b', { y: 2 });
    await expect(
      rollbackTo(pg as unknown as import('pg').PoolClient, {
        rule_id: a.ruleId,
        target_hash: b.versionHash,
        actor: 'info',
      }),
    ).rejects.toThrow(/belongs to rule_id/);
  });

  it('getOperationalActive：优先 pointer，缺省回退到 state=active 最新', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('active-fallback', { n: 1 });
    // 状态列上 v1 是 active，无 pointer → 应回退到 v1
    const fb = await getOperationalActive(pg as unknown as import('pg').PoolClient, ruleId);
    expect(fb?.version_hash).toBe(v1);
    expect(fb?.source).toBe('state');

    // 写 pointer
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2 }, author: 'clin', state: 'active', parent_hashes: [v1],
    });
    await pg.query(
      `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by) VALUES ($1, $2, 'tester')`,
      [ruleId, v2.version_hash],
    );
    const ptr = await getOperationalActive(pg as unknown as import('pg').PoolClient, ruleId);
    expect(ptr?.version_hash).toBe(v2.version_hash);
    expect(ptr?.source).toBe('pointer');
  });
});

// =============================================================================
// 6. Fastify 路由端到端
// =============================================================================
describe('Fastify /v1/versioning/* routes', () => {
  beforeAll(async () => {
    app = Fastify({ logger: false });
    await registerVersioningRoutes(app);
    await app.ready();
  });

  it('POST /v1/versioning/branch → 201 + branch row', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-branch', { n: 1 });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/branch',
      payload: { rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin' },
    });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.branch.name).toBe('main');
    expect(j.branch.version_hash).toBe(versionHash);
  });

  it('POST /v1/versioning/branch 同 name → 409 BRANCH_EXISTS', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-branch-dup', { n: 1 });
    await app.inject({
      method: 'POST',
      url: '/v1/versioning/branch',
      payload: { rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin' },
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/branch',
      payload: { rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin' },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('BRANCH_EXISTS');
  });

  it('GET /v1/versioning/branch → 列表', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-branch-list', { n: 1 });
    await app.inject({
      method: 'POST',
      url: '/v1/versioning/branch',
      payload: { rule_id: ruleId, name: 'main', version_hash: versionHash, created_by: 'clin' },
    });
    const r = await app.inject({ method: 'GET', url: `/v1/versioning/branch?rule_id=${ruleId}` });
    expect(r.statusCode).toBe(200);
    expect(r.json().branches).toHaveLength(1);
  });

  it('POST /v1/versioning/tag → 201', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-tag', { n: 1 });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/tag',
      payload: { rule_id: ruleId, name: 'v1.0.0', version_hash: versionHash, created_by: 'clin' },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().tag.is_immutable).toBe(true);
  });

  it('POST /v1/versioning/tag 同 name → 409 TAG_EXISTS', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-tag-dup', { n: 1 });
    await app.inject({
      method: 'POST',
      url: '/v1/versioning/tag',
      payload: { rule_id: ruleId, name: 'v1', version_hash: versionHash, created_by: 'clin' },
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/tag',
      payload: { rule_id: ruleId, name: 'v1', version_hash: versionHash, created_by: 'clin' },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('TAG_EXISTS');
  });

  it('POST /v1/versioning/diff → diff 详情', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('route-diff', { a: 1, b: 2 });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { a: 1, c: 3 }, author: 'clin', state: 'draft', parent_hashes: [v1],
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/diff',
      payload: { a_hash: v1, b_hash: v2.version_hash },
    });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.diff.added.map((x: any) => x.path)).toContain('c');
    expect(j.diff.removed.map((x: any) => x.path)).toContain('b');
  });

  it('POST /v1/versioning/merge 无冲突 → 201', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('route-merge', {
      severity: 'block', message_template: '原话',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: { severity: 'block', message_template: '原话', target_codes: ['cefoperazone'] },
      author: 'clin', state: 'testing', parent_hashes: [v1],
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: { rule_id: ruleId, a_hash: v1, b_hash: v2.version_hash, author: 'clin' },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().merge.merged_version_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('POST /v1/versioning/merge 冲突 → 409 MERGE_CONFLICT', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('route-merge-c', {
      severity: 'block', message_template: 'A',
    });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId,
      body: { severity: 'warn', message_template: 'B' },
      author: 'clin', state: 'testing', parent_hashes: [v1],
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: { rule_id: ruleId, a_hash: v1, b_hash: v2.version_hash, author: 'clin' },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('MERGE_CONFLICT');
    expect(r.json().error.conflicts.length).toBeGreaterThanOrEqual(2);
  });

  it('POST /v1/versioning/rollback → 201 + 新 version_hash', async () => {
    const { ruleId, versionHash: v1 } = await makeRuleWithActiveVersion('route-rb', { x: 1 });
    const v2 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { x: 2 }, author: 'clin', state: 'active', parent_hashes: [v1],
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/rollback',
      payload: { rule_id: ruleId, target_hash: v1, actor: 'info-001', message: '紧急回滚' },
    });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.rollback.target_hash).toBe(v1);
    expect(j.rollback.prev_active_hash).toBe(v2.version_hash);
    expect(j.rollback.new_version_hash).not.toBe(v1);
  });

  it('GET /v1/versioning/active → 读取运行态 active', async () => {
    const { ruleId, versionHash } = await makeRuleWithActiveVersion('route-active', { x: 1 });
    const r = await app.inject({ method: 'GET', url: `/v1/versioning/active?rule_id=${ruleId}` });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.active.version_hash).toBe(versionHash);
  });
});
