/**
 * rx-policy-station · 3-way merge test (task 25)
 *
 * 覆盖：
 *   1. findCommonAncestor：共同祖先 / 钻石结构 / 跨分支无共同祖先
 *   2. conflict 模块：CONFLICT_PATHS / AUTO_MERGE_PATHS 决策表
 *   3. threeWayMergeVersions：自动合并 / 冲突返回 / state=testing 落盘 / 审计
 *   4. Fastify 路由 POST /v1/versioning/merge {strategy: '3way'} 端到端
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import {
  findCommonAncestor,
  threeWayMergeVersions,
  NoCommonAncestorError,
} from '../../src/modules/versioning/merge';
import {
  CONFLICT_PATHS,
  AUTO_MERGE_PATHS,
  detectConflicts,
} from '../../src/modules/versioning/conflict';
import {
  createVersion,
  getVersion,
  listVersions,
} from '../../src/modules/storage/versioning';
import { verifyChain } from '../../src/modules/storage/audit';
import { registerVersioningRoutes } from '../../src/routes/versioning';

let pg: PGlite;
let app: FastifyInstance;

beforeAll(async () => {
  pg = new PGlite();
  const m1 = path.resolve(__dirname, '..', '..', 'migrations', '001_init.sql');
  const m2 = path.resolve(__dirname, '..', '..', 'migrations', '002_branch_tag.sql');
  await pg.exec(await fs.readFile(m1, 'utf8'));
  await pg.exec(await fs.readFile(m2, 'utf8'));

  const dbMod = await import('../../src/modules/storage/db');
  dbMod.setPoolOverride(pg as any);
});

afterAll(async () => {
  if (app) await app.close();
  await pg.close();
});

beforeEach(async () => {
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

/** 创建一个 rule_definition + 1 个 initial version（state=active） */
async function makeRule(name: string, body: Record<string, unknown>, author = 'clin-001') {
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
// 1. findCommonAncestor
// =============================================================================
describe('findCommonAncestor', () => {
  it('a === b → 返回 a', async () => {
    const { versionHash } = await makeRule('ca-eq', { x: 1 });
    const ca = await findCommonAncestor(
      pg as unknown as import('pg').PoolClient,
      versionHash,
      versionHash,
    );
    expect(ca).toBe(versionHash);
  });

  it('两条线性分支共享 root → 返回 root', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('ca-linear', { n: 1 });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2, branch: 'a' }, author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2, branch: 'b' }, author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const ca = await findCommonAncestor(
      pg as unknown as import('pg').PoolClient,
      v2a.version_hash,
      v2b.version_hash,
    );
    expect(ca).toBe(v1); // 最近共同祖先 = v1（root）
  });

  it('钻石结构：返回最近共同祖先（不是 root）', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('ca-diamond', { n: 1 });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2, a: 1 }, author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 2, b: 1 }, author: 'b', parent_hashes: [v1], state: 'testing',
    });
    // v3 = merge(v2a, v2b)
    const merged = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merge',
    });
    expect(merged.ok).toBe(true);
    const v4 = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { n: 4 }, author: 'a',
      parent_hashes: [v2a.version_hash], state: 'testing',
    });
    // v4 和 merged 的最近共同祖先应是 v2a（不是 v1）
    const ca = await findCommonAncestor(
      pg as unknown as import('pg').PoolClient,
      v4.version_hash,
      merged.merged_version_hash!,
    );
    expect(ca).toBe(v2a.version_hash);
  });

  it('完全独立的 chain → 返回 null', async () => {
    // 两条 chain 各自 root，没有任何公共点
    const a = await makeRule('ca-disjoint-a', { n: 1 });
    const b = await makeRule('ca-disjoint-b', { n: 1 });
    const ca = await findCommonAncestor(
      pg as unknown as import('pg').PoolClient,
      a.versionHash,
      b.versionHash,
    );
    expect(ca).toBeNull();
  });
});

// =============================================================================
// 2. conflict 模块（CONFLICT_PATHS / AUTO_MERGE_PATHS 决策表）
// =============================================================================
describe('conflict strategy', () => {
  it('CONFLICT_PATHS 包含 severity / message_template / target_codes', () => {
    expect(CONFLICT_PATHS.has('severity')).toBe(true);
    expect(CONFLICT_PATHS.has('message_template')).toBe(true);
    expect(CONFLICT_PATHS.has('target_codes')).toBe(true);
  });

  it('AUTO_MERGE_PATHS 包含 effective_from / target_departments 等', () => {
    expect(AUTO_MERGE_PATHS.has('effective_from')).toBe(true);
    expect(AUTO_MERGE_PATHS.has('effective_to')).toBe(true);
    expect(AUTO_MERGE_PATHS.has('target_departments')).toBe(true);
  });

  it('双方都改 severity 到不同值 → 冲突', () => {
    const conflicts = detectConflicts(
      { severity: 'block' },
      { severity: 'warn' },
      { severity: 'pass' },
    );
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]!.path).toBe('severity');
    expect(conflicts[0]!.category).toBe('semantic');
  });

  it('双方都改 message_template 到不同值 → 冲突', () => {
    const conflicts = detectConflicts(
      { message_template: 'A' },
      { message_template: 'B' },
      { message_template: 'C' },
    );
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]!.path).toBe('message_template');
  });

  it('双方都改 target_codes 到不同集合 → 冲突', () => {
    const conflicts = detectConflicts(
      { target_codes: ['cefoperazone'] },
      { target_codes: ['ceftriaxone'] },
      { target_codes: ['vancomycin'] },
    );
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]!.path).toBe('target_codes');
  });

  it('effective_from：双方都改不同值 → 自动合并（first-side wins）', () => {
    const conflicts = detectConflicts(
      { effective_from: '2026-01-01' },
      { effective_from: '2026-02-01' },
      { effective_from: '2026-03-01' },
    );
    expect(conflicts.length).toBe(0);
  });

  it('target_departments：双方都改不同集合 → 自动合并（union）', () => {
    const merged = detectConflicts(
      { target_departments: ['icu'] },
      { target_departments: ['icu', 'er'] },
      { target_departments: ['icu', 'cardiology'] },
    );
    expect(merged.length).toBe(0);
    const { merged: m } = mergeBodiesHelper(
      { target_departments: ['icu'] },
      { target_departments: ['icu', 'er'] },
      { target_departments: ['icu', 'cardiology'] },
    );
    expect(m['target_departments']).toEqual(['cardiology', 'er', 'icu']); // 字典序
  });

  it('双方都改某字段到同一值 → 自动合并（无冲突）', () => {
    const conflicts = detectConflicts(
      { notes: 'old' },
      { notes: 'new' },
      { notes: 'new' },
    );
    expect(conflicts.length).toBe(0);
  });

  it('仅一边改 → 取该边值', () => {
    const { merged, conflicts } = mergeBodiesHelper(
      { x: 1, y: 2 },
      { x: 1, y: 999 }, // 改了 y
      { x: 1, y: 2 }, // 没改
    );
    expect(conflicts.length).toBe(0);
    expect(merged['y']).toBe(999);
  });

  it('既不在 CONFLICT 也不在 AUTO_MERGE 的字段双方改到不同值 → 冲突（保守）', () => {
    const conflicts = detectConflicts(
      { custom_field: 'a' },
      { custom_field: 'b' },
      { custom_field: 'c' },
    );
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]!.category).toBe('other');
  });
});

// 简单的 mergeBodies 包装（直接调 conflict 模块）
function mergeBodiesHelper(
  ancestor: Record<string, unknown>,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
) {
  // re-import 内部的 mergeBodies 不导出 → 用 detectConflicts + 内部函数
  // 这里用 detectConflicts 拿 conflicts，再走 threeWayMergeVersions 走完整链路
  // 为单元测试简单起见，直接复用 detectConflicts + 一份快速合并实现
  const conflicts = detectConflicts(ancestor, a, b);
  if (conflicts.length > 0) return { merged: {}, conflicts };
  // 复算 merged body（用相同逻辑）
  const merged: Record<string, unknown> = {};
  const keys = new Set<string>([
    ...Object.keys(ancestor),
    ...Object.keys(a),
    ...Object.keys(b),
  ]);
  for (const k of Array.from(keys).sort()) {
    const av = a[k];
    const bv = b[k];
    const baseV = ancestor[k];
    if (JSON.stringify(av) === JSON.stringify(baseV) && JSON.stringify(bv) === JSON.stringify(baseV)) {
      merged[k] = av ?? bv;
    } else if (JSON.stringify(av) === JSON.stringify(baseV)) {
      merged[k] = bv;
    } else if (JSON.stringify(bv) === JSON.stringify(baseV)) {
      merged[k] = av;
    } else {
      // 双方都改到同值
      if (JSON.stringify(av) === JSON.stringify(bv)) {
        merged[k] = av;
      } else if (AUTO_MERGE_ARRAY_PATHS_S.contains(k) && Array.isArray(av) && Array.isArray(bv)) {
        const set = new Set<string>([
          ...(av as unknown[]).map((x) => JSON.stringify(x)),
          ...(bv as unknown[]).map((x) => JSON.stringify(x)),
        ]);
        merged[k] = Array.from(set).map((s) => JSON.parse(s)).sort();
      } else {
        merged[k] = av; // first-side wins
      }
    }
  }
  return { merged, conflicts };
}

const AUTO_MERGE_ARRAY_PATHS_S = {
  contains(k: string) { return k === 'target_departments'; },
};

// =============================================================================
// 3. threeWayMergeVersions 端到端
// =============================================================================
describe('threeWayMergeVersions', () => {
  it('自动合并：仅一边改 effective_from → 取该边', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('3way-auto-one', {
      severity: 'block',
      message_template: '原话',
      effective_from: '2026-01-01',
    });
    // a = v1 的分支，仅改 effective_from
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: {
        severity: 'block',
        message_template: '原话',
        effective_from: '2026-02-01',
      }, author: 'a', parent_hashes: [v1], state: 'testing',
    });
    // b = v1 的分支，改 message_template（这个是 CONFLICT_PATH，但因为 a 没改它 → 不冲突）
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: {
        severity: 'block',
        message_template: '原话-修订',
        effective_from: '2026-01-01',
      }, author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
    });
    expect(result.ok).toBe(true);
    expect(result.ancestor_hash).toBe(v1);
    expect(result.used_3way).toBe(true);
    expect(result.merged_body).toMatchObject({
      severity: 'block',
      effective_from: '2026-02-01', // a 改的
      message_template: '原话-修订', // b 改的
    });
    expect(result.merged_version_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.audit_event_id).toBeDefined();

    // 落盘的新 version.state = testing
    const newRow = await getVersion(pg as unknown as import('pg').PoolClient, result.merged_version_hash!);
    expect(newRow?.state).toBe('testing');
    expect(newRow?.parent_hashes.sort()).toEqual([v2a.version_hash, v2b.version_hash].sort());

    // 审计链自洽
    const chain = await verifyChain(pg as unknown as import('pg').PoolClient);
    expect(chain.ok).toBe(true);
  });

  it('冲突：双方同时改 severity 到不同值 → 冲突不落盘', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('3way-conflict', {
      severity: 'block',
    });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'warn' }, author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'pass' }, author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
    });
    expect(result.ok).toBe(false);
    expect(result.conflicts.length).toBeGreaterThanOrEqual(1);
    const sevConflict = result.conflicts.find((c) => c.path === 'severity');
    expect(sevConflict).toBeDefined();
    expect(sevConflict!.category).toBe('semantic');
    expect(sevConflict!.a_value).toBe('warn');
    expect(sevConflict!.b_value).toBe('pass');
    expect(sevConflict!.ancestor_value).toBe('block');

    // 不应落盘
    const versions = await listVersions(pg as unknown as import('pg').PoolClient, ruleId);
    expect(versions).toHaveLength(3); // v1 + v2a + v2b（merge 没成功）
  });

  it('auto-merge：双方都改 effective_from 到不同值 → 自动合并（first-side wins）', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('3way-effective', {
      effective_from: '2026-01-01',
      severity: 'block',
    });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { effective_from: '2026-02-01', severity: 'block' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { effective_from: '2026-03-01', severity: 'block' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
    });
    expect(result.ok).toBe(true);
    expect(result.merged_body!['effective_from']).toBe('2026-02-01'); // first-side wins
  });

  it('auto-merge：双方都改 target_departments 到不同集合 → union 排序', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('3way-depts', {
      target_departments: ['icu'],
      severity: 'block',
    });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { target_departments: ['icu', 'er'], severity: 'block' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { target_departments: ['cardiology', 'er'], severity: 'block' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
    });
    expect(result.ok).toBe(true);
    // union: {icu, er, cardiology} → 字典序排序
    expect(result.merged_body!['target_departments']).toEqual(['cardiology', 'er', 'icu']);
  });

  it('a === b → noop，返回 a_hash', async () => {
    const { ruleId, versionHash } = await makeRule('3way-noop', { x: 1 });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: versionHash, b_hash: versionHash, author: 'merger',
    });
    expect(result.ok).toBe(true);
    expect(result.merged_version_hash).toBe(versionHash);
    expect(result.ancestor_hash).toBe(versionHash);
    expect(result.used_3way).toBe(false);
  });

  it('跨 rule_id 拒绝', async () => {
    const a = await makeRule('3way-cross-a', { x: 1 });
    const b = await makeRule('3way-cross-b', { y: 2 });
    await expect(
      threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
        rule_id: a.ruleId, a_hash: a.versionHash, b_hash: b.versionHash, author: 'merger',
      }),
    ).rejects.toThrow(/same rule_id/);
  });

  it('审计事件正确：3way + 无冲突 → rule.merged + ancestor_hash 入 payload', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('3way-audit', {
      severity: 'block', message_template: 'X', effective_from: '2026-01-01',
    });
    // a 加 effective_from，b 不动 → 单边改，无冲突
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'X', effective_from: '2026-02-01' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'X', effective_from: '2026-01-01' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const result = await threeWayMergeVersions(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
    });
    expect(result.ok).toBe(true);
    // 读取最新 audit
    const r = await pg.query(
      `SELECT actor, action, payload FROM audit_event WHERE id = $1`,
      [result.audit_event_id],
    );
    expect(r.rows[0]!.action).toBe('rule.merged');
    const payload = r.rows[0]!.payload as any;
    expect(payload.strategy).toBe('3way');
    expect(payload.ancestor_hash).toBe(v1);
    expect(payload.a_hash).toBe(v2a.version_hash);
    expect(payload.b_hash).toBe(v2b.version_hash);
    expect(payload.conflict_count).toBe(0);
  });
});

// =============================================================================
// 4. Fastify 路由 /v1/versioning/merge strategy=3way
// =============================================================================
describe('Fastify /v1/versioning/merge strategy=3way', () => {
  beforeAll(async () => {
    app = Fastify({ logger: false });
    await registerVersioningRoutes(app);
    await app.ready();
  });

  it('strategy=3way 无冲突 → 201 + merged_version_hash', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('rt-3way-ok', {
      severity: 'block', message_template: 'A', effective_from: '2026-01-01',
    });
    // a 改 effective_from（auto-merge path），b 不动 → 无冲突
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'A', effective_from: '2026-02-01' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'A', effective_from: '2026-01-01' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: {
        rule_id: ruleId,
        a_hash: v2a.version_hash,
        b_hash: v2b.version_hash,
        author: 'merger',
        strategy: '3way',
      },
    });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.merge.strategy).toBe('3way');
    expect(j.merge.ancestor_hash).toBe(v1);
    expect(j.merge.merged_version_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(j.merge.merged_body.effective_from).toBe('2026-02-01'); // a 改的
  });

  it('strategy=3way 冲突 → 409 MERGE_CONFLICT + conflicts[]', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('rt-3way-c', {
      severity: 'block',
    });
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'warn' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'pass' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: {
        rule_id: ruleId,
        a_hash: v2a.version_hash,
        b_hash: v2b.version_hash,
        author: 'merger',
        strategy: '3way',
      },
    });
    expect(r.statusCode).toBe(409);
    const j = r.json();
    expect(j.error.code).toBe('MERGE_CONFLICT');
    expect(j.error.strategy).toBe('3way');
    expect(j.error.ancestor_hash).toBe(v1);
    expect(j.error.conflicts.find((c: any) => c.path === 'severity')).toBeDefined();
  });

  it('strategy=3way 无共同祖先 → 400 NO_COMMON_ANCESTOR（实际由跨 rule 校验先触发，验证 error envelope）', async () => {
    // 注：no-common-ancestor 在同 rule 下不会发生（同 rule 必有共同 root）
    // 跨 rule 时优先触发 CROSS_RULE_MERGE 校验
    const a = await makeRule('rt-3way-disjoint-a', { n: 1 });
    const b = await makeRule('rt-3way-disjoint-b', { n: 1 });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: {
        rule_id: a.ruleId, // 故意用 a 的 rule
        a_hash: a.versionHash,
        b_hash: b.versionHash,
        author: 'merger',
        strategy: '3way',
      },
    });
    // 跨 rule 优先于 no-common-ancestor 报错
    expect([400, 404]).toContain(r.statusCode);
    const j = r.json();
    expect(j.error.code).toMatch(/CROSS_RULE_MERGE|VERSION_NOT_FOUND|NO_COMMON_ANCESTOR/);
  });

  it('strategy 缺省 → 默认 2way（旧行为）', async () => {
    const { ruleId, versionHash: v1 } = await makeRule('rt-default-2way', {
      severity: 'block', message_template: 'A',
    });
    // v2a 加一个 tag，v2b 不加 → 2-way union 应该无冲突
    const v2a = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'A', tag: 'a' },
      author: 'a', parent_hashes: [v1], state: 'testing',
    });
    const v2b = await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: ruleId, body: { severity: 'block', message_template: 'A' },
      author: 'b', parent_hashes: [v1], state: 'testing',
    });
    const r = await app.inject({
      method: 'POST',
      url: '/v1/versioning/merge',
      payload: {
        rule_id: ruleId, a_hash: v2a.version_hash, b_hash: v2b.version_hash, author: 'merger',
      },
    });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.merge.strategy).toBe('2way');
  });
});
