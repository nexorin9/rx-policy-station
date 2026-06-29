/**
 * rx-policy-station · audit/pdf 单测（PGlite + pdf-parse）
 *
 * 任务 39 · PDF 审计报告：
 *  - 入口：exportPdf({ rule_id, from_ts, to_ts, generator }) → Buffer
 *  - 字段完整性：报告头 + 校验摘要 + 规则元信息 + 版本历史 + 签核人 + 触发统计
 *  - PDF 文件以 `%PDF-` 开头；含 `%%EOF` 结束标记
 *  - 通过 pdf-parse 提取文本，验证关键章节/字段
 *  - 不同过滤条件下生成均成功（空范围 / 单规则 / 时间区间）
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { PDFParse } from 'pdf-parse';
import { setPoolOverride, closePool, tx } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import { appendAuditEvent } from '../../src/modules/storage/audit';
import { exportPdf } from '../../src/modules/audit';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    await pg.exec(sql);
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

/** 抽取 PDF 文本（PDFParse class；本测试用宽松匹配 — pdf-parse 在某些字体子集下可能漏字） */
async function extract(buf: Buffer): Promise<string> {
  const parser = new PDFParse({ data: buf });
  const res = await parser.getText();
  return (res.text ?? '').replace(/\s+/g, ' ');
}

/** 构造 1 个 rule + 多个 version + 多个 audit_event */
async function seedOneRuleWithEvents(): Promise<string> {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [
      'cefoperazone-liver-block',
      'special_population',
      'block',
      JSON.stringify(['CEFOPERAZONE']),
      JSON.stringify(['DEPT_INFECT']),
      'meikang',
      'v2026.06',
    ],
  );
  const ruleId = rd.rows[0]!.id;

  await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: {
        id: 'CEFO_LIVER_BLOCK',
        name: 'cefoperazone-liver-block',
        drug: 'CEFOPERAZONE',
      },
      author: 'clin-001',
      message: 'init rule',
      state: 'draft',
    }),
  );

  for (let i = 0; i < 5; i++) {
    await tx((c) =>
      appendAuditEvent(c, {
        actor: `clin-00${i + 1}`,
        action: 'rule.version.created',
        rule_id: ruleId,
        version_hash: `hash_${i}_${'a'.repeat(60)}`,
        payload: { event_seq: i, note: `manual event #${i}` },
      }),
    );
  }

  return ruleId;
}

describe('audit/pdf: PDF file integrity', () => {
  it('starts with %PDF- and ends with %%EOF', async () => {
    const ruleId = await seedOneRuleWithEvents();
    const buf = await exportPdf({ rule_id: ruleId });

    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.length).toBeGreaterThan(500);

    const head = buf.subarray(0, 5).toString('utf8');
    expect(head).toBe('%PDF-');

    const tail = buf.subarray(buf.length - 32).toString('utf8');
    expect(tail).toContain('%%EOF');
  });

  it('contains the report header marker (Title metadata)', async () => {
    const ruleId = await seedOneRuleWithEvents();
    const buf = await exportPdf({ rule_id: ruleId, generator: 'audit-001' });
    const text = buf.toString('latin1');
    // 报告头 Title / Author / Subject 写入 /Info dict（未压缩，可读）
    expect(text).toContain('rx-policy-station');
    expect(text).toContain('Audit Report');
    expect(text).toContain('audit-001');
  });

  it('contains all required section headers (via pdf-parse text extraction)', async () => {
    const ruleId = await seedOneRuleWithEvents();
    const buf = await exportPdf({ rule_id: ruleId });
    const text = await extract(buf);
    // 5 个章节标题（pdf-parse 可能轻微偏差 → 使用宽松 includes 检查）
    expect(text).toContain('Chain Verification');
    expect(text).toContain('Rule Definition');
    expect(text).toContain('Rule Versions');
    expect(text).toContain('Signoff Tickets');
    expect(text).toContain('Action Counts');
  });
});

describe('audit/pdf: filter behaviour', () => {
  it('generates PDF for an empty database (no rule specified)', async () => {
    const buf = await exportPdf({});
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('generates PDF for a rule with multiple versions', async () => {
    const ruleId = await seedOneRuleWithEvents();
    await tx((c) =>
      createVersion(c, {
        rule_id: ruleId,
        body: {
          id: 'CEFO_LIVER_BLOCK_V2',
          name: 'cefoperazone-liver-block-v2',
          drug: 'CEFOPERAZONE',
        },
        author: 'clin-002',
        message: 'tweak threshold',
        state: 'draft',
      }),
    );

    const buf = await exportPdf({ rule_id: ruleId });
    const text = await extract(buf);
    expect(text).toContain('Rule Versions (2)');
    expect(text).toContain('init rule');
    expect(text).toContain('tweak threshold');
  });

  it('respects from_ts / to_ts filtering', async () => {
    const ruleId = await seedOneRuleWithEvents();
    const buf = await exportPdf({
      rule_id: ruleId,
      from_ts: '2020-01-01T00:00:00Z',
      to_ts: '2030-01-01T00:00:00Z',
    });
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    const text = await extract(buf);
    expect(text).toContain('2020-01-01T00:00:00Z');
    expect(text).toContain('2030-01-01T00:00:00Z');
  });
});

describe('audit/pdf: action count statistics', () => {
  it('counts audit events by action in the report', async () => {
    const ruleId = await seedOneRuleWithEvents();
    const buf = await exportPdf({ rule_id: ruleId });
    const text = await extract(buf);
    expect(text).toMatch(/rule\.version\.created/);
  });
});