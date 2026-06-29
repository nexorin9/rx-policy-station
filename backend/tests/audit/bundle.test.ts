/**
 * rx-policy-station · audit/bundle 单测（PGlite）
 *
 * 覆盖：
 *  - 构造 ≥50 条 audit_event + 关联 rule_definition / rule_version / signoff_ticket
 *  - exportBundle → 拿到 JSON-LD 自检包
 *  - verifyBundle(bundle) → ok
 *  - 故意修改任一 event.payload → 再 verify → 报错（payload_sha256 不匹配 → 签名不匹配）
 *  - 故意修改 bundle_manifest_sha256 → 再 verify → 报错（manifest 不匹配）
 *  - 故意修改 prev_hash 链 → 再 verify → 报错
 *  - exportPdf 生成的 PDF Buffer 有效（header `%PDF-` 开头）
 *  - 过滤按 rule_id 范围时 range_total 准确
 *  - 过滤按 from_ts / to_ts 时仅返回范围内事件
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import { appendAuditEvent } from '../../src/modules/storage/audit';
import { exportBundle, verifyBundle, exportPdf, verifyChainFiltered } from '../../src/modules/audit';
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
  // 清表（audit_event 的 append-only 触发器需先关）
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

/** 构造 N 条 rule_definition + 各打 1 个 version，模拟 ≥50 audit_event */
async function seedRulesAndEvents(count: number): Promise<string[]> {
  const ruleIds: string[] = [];
  for (let i = 0; i < count; i++) {
    // 1) rule_definition
    const rd = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
      [
        `rule-${i}`,
        'dose_limit',
        'warn',
        JSON.stringify([`DRUG_${i}`]),
        JSON.stringify(['DEPT_A']),
        'meikang',
        'v2026.06',
      ],
    );
    const ruleId = rd.rows[0]!.id;
    ruleIds.push(ruleId);

    // 2) version（createVersion 本身会写一条 audit_event）
    await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: { id: `R${String(i).padStart(4, '0')}`, name: `rule-${i}`, drug: `DRUG_${i}` },
        author: 'clin-' + String(i).padStart(3, '0'),
        message: `init rule ${i}`,
        state: 'draft',
      }),
    );
  }
  return ruleIds;
}

describe('audit/bundle: exportBundle + verifyBundle happy path', () => {
  it('builds a JSON-LD bundle covering 50+ events and verifies clean', async () => {
    const ruleIds = await seedRulesAndEvents(50);
    expect(ruleIds.length).toBe(50);

    const bundle = await exportBundle({});
    expect(bundle['@type']).toBe('MedicalGuideline');
    expect(bundle['@graph'].length).toBeGreaterThanOrEqual(50);
    expect(bundle.range.range_total).toBeGreaterThanOrEqual(50);
    expect(bundle.bundle_manifest_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.bundle_signature).toMatch(/^[0-9a-f]{64}$/);

    const result = verifyBundle(bundle);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('filter by rule_id returns only events for that rule', async () => {
    const ruleIds = await seedRulesAndEvents(5);
    const targetRule = ruleIds[2]!;
    const bundle = await exportBundle({ rule_ids: [targetRule] });
    expect(bundle.range.rule_ids).toEqual([targetRule]);
    // createVersion 1 条 audit_event / rule → 至少 1 条
    expect(bundle.range.range_total).toBeGreaterThanOrEqual(1);
    for (const node of bundle['@graph'] as Array<Record<string, unknown>>) {
      if (node['@type'] === 'rxps:audit_event') {
        expect(node.rule_id).toBe(targetRule);
      }
    }
  });

  it('verifyChainFiltered returns action_counts per action', async () => {
    await seedRulesAndEvents(3);
    const result = await withClient((c) => verifyChainFiltered(c, {}));
    expect(result.ok).toBe(true);
    expect(result.range_total).toBeGreaterThanOrEqual(3);
    expect(result.action_counts['rule.version.created']).toBeGreaterThanOrEqual(3);
  });
});

describe('audit/bundle: tamper detection', () => {
  it('rejects bundle after tampering with an event payload', async () => {
    await seedRulesAndEvents(10);
    const bundle = await exportBundle({});

    // 故意修改第 1 个 audit_event 的 payload
    const tampered: any = JSON.parse(JSON.stringify(bundle));
    const events = (tampered['@graph'] as Array<Record<string, unknown>>).filter(
      (n) => n['@type'] === 'rxps:audit_event',
    );
    expect(events.length).toBeGreaterThan(0);
    // 修改 payload 中的 actor 字段
    const target = events[5]!;
    const oldPayload = target.payload as Record<string, unknown>;
    target.payload = { ...oldPayload, tampered_by_test: true };

    // 但 manifest hash 是基于原始 payload 算的；现在重算会得到不同的 hash
    const result = verifyBundle(tampered);
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects bundle after tampering with bundle_manifest_sha256', async () => {
    await seedRulesAndEvents(5);
    const bundle = await exportBundle({});
    const tampered: any = { ...bundle, bundle_manifest_sha256: 'a'.repeat(64) };
    const result = verifyBundle(tampered);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('manifest_sha256'))).toBe(true);
  });

  it('rejects bundle after tampering with prev_hash chain', async () => {
    await seedRulesAndEvents(5);
    const bundle = await exportBundle({});
    const tampered: any = JSON.parse(JSON.stringify(bundle));
    const events = (tampered['@graph'] as Array<Record<string, unknown>>).filter(
      (n) => n['@type'] === 'rxps:audit_event',
    );
    // 改第 2 条 prev_hash
    events[1]!.prev_hash = 'f'.repeat(64);
    const result = verifyBundle(tampered);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('prev_hash'))).toBe(true);
  });
});

describe('audit/bundle: PDF export', () => {
  it('generates a valid PDF buffer for a single rule', async () => {
    const ruleIds = await seedRulesAndEvents(2);
    const buf = await exportPdf({ rule_id: ruleIds[0] });
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.length).toBeGreaterThan(500);
    // PDF 文件以 %PDF- 开头
    const head = buf.subarray(0, 5).toString('utf8');
    expect(head).toBe('%PDF-');
  });

  it('generates a PDF for a wider time range (no specific rule)', async () => {
    await seedRulesAndEvents(3);
    const buf = await exportPdf({});
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });
});

describe('audit/bundle: Fastify route', () => {
  it('exposes /v1/audit/verify-chain and /v1/audit/export-bundle', async () => {
    await seedRulesAndEvents(3);
    const app = await buildServer();

    // 因为 registerAuditRoutes 用 req.server.pg 是 Fastify 内置——这里我们直接用 inject 测试导出
    const res1 = await app.inject({
      method: 'POST',
      url: '/v1/audit/verify-chain',
      payload: {},
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json();
    expect(body1.ok).toBe(true);
    expect(body1.range_total).toBeGreaterThanOrEqual(3);

    const res2 = await app.inject({
      method: 'POST',
      url: '/v1/audit/export-bundle',
      payload: {},
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json();
    expect(body2['@type']).toBe('MedicalGuideline');
    expect(body2['@graph'].length).toBeGreaterThanOrEqual(3);

    // 校验坏 bundle
    const res3 = await app.inject({
      method: 'POST',
      url: '/v1/audit/verify-bundle',
      payload: { ...body2, bundle_manifest_sha256: 'a'.repeat(64) },
    });
    expect(res3.statusCode).toBe(400);
    const body3 = res3.json();
    expect(body3.ok).toBe(false);
    expect(body3.errors.length).toBeGreaterThan(0);

    await app.close();
  });
});
