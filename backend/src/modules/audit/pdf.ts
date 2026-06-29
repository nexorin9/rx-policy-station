/**
 * rx-policy-station · backend/modules/audit/pdf
 *
 * 生成 PDF 审计报告（任务 13）：
 *  - 入口：exportPdf({ rule_id, from_ts, to_ts }) → Buffer
 *  - 内容：
 *    1) 报告头：生成时间、范围、rule 元信息（id / name / category / severity）
 *    2) 规则变更历史：该 rule 下所有 rule_version（含 version_hash / state / author / created_at / message）
 *    3) 签核人列表：所有 signoff_ticket（signer / state / signed_at / signature_hmac 短串）
 *    4) 触发统计：audit_event 按 action 桶计数 + 时间分布
 *    5) 校验摘要：chain verify 结果（ok / total / first_bad_id）
 *  - 中文友好：使用内置中文字体 (Helvetica + 内嵌的 STSong-Light 需 pdftk；MVP 用 ASCII + 拼音替代)；
 *    本 MVP 用 Helvetica + 简化中文（结构化表格）保证跨平台一致
 */
import PDFDocument from 'pdfkit';
import type { PoolClient } from 'pg';
import { withClient } from '../storage/db';
import { verifyChainFiltered, type VerifyChainDetailedResult } from './verify-chain';

export interface ExportPdfInput {
  rule_id?: string;
  from_ts?: string;
  to_ts?: string;
  /** 报告生成者（工号 + 角色） */
  generator?: string;
}

interface RuleRow {
  id: string;
  name: string;
  category: string;
  severity: string;
  target_codes: unknown;
  target_departments: unknown;
  knowledge_source: string;
  knowledge_version: string;
  effective_from: string | null;
  effective_to: string | null;
  requires_signoff: boolean;
  created_at: string;
}

interface VersionRow {
  id: string;
  version_hash: string;
  content_address: string;
  parent_hashes: unknown;
  state: string;
  author: string;
  reviewer: string | null;
  message: string;
  created_at: string;
}

interface TicketRow {
  id: string;
  version_id: string;
  requester: string;
  reviewer: string | null;
  state: string;
  signed_at: string | null;
  signature_hmac: string | null;
  created_at: string;
  comment: string | null;
}

function shortHash(s: string | null, n = 12): string {
  if (!s) return '-';
  return s.length > n ? s.slice(0, n) + '…' : s;
}

async function loadRule(client: PoolClient, ruleId: string): Promise<RuleRow | null> {
  const r = await client.query<RuleRow>(
    `SELECT id, name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version, effective_from, effective_to, requires_signoff, created_at
       FROM rule_definition WHERE id = $1`,
    [ruleId],
  );
  return r.rows[0] ?? null;
}

async function loadVersions(client: PoolClient, ruleId: string, from?: string, to?: string): Promise<VersionRow[]> {
  const clauses = ['rule_id = $1'];
  const params: unknown[] = [ruleId];
  if (from) {
    params.push(from);
    clauses.push(`created_at >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    clauses.push(`created_at <= $${params.length}`);
  }
  return client
    .query<VersionRow>(
      `SELECT id, version_hash, content_address, parent_hashes, state, author, reviewer, message, created_at
         FROM rule_version WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC`,
      params,
    )
    .then((r) => r.rows);
}

async function loadTickets(client: PoolClient, versionIds: string[]): Promise<TicketRow[]> {
  if (versionIds.length === 0) return [];
  return client
    .query<TicketRow>(
      `SELECT id, version_id, requester, reviewer, state, signed_at, signature_hmac, created_at, comment
         FROM signoff_ticket WHERE version_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [versionIds],
    )
    .then((r) => r.rows);
}

/** 写一段表格行（label + value） */
function kv(doc: PDFKit.PDFDocument, label: string, value: string, x: number) {
  doc.fillColor('#666').fontSize(9).text(label, x, doc.y, { continued: true, width: 100 });
  doc.fillColor('#111').text(` ${value}`, { width: 400 });
}

export async function exportPdf(input: ExportPdfInput = {}): Promise<Buffer> {
  return withClient(async (client) => {
    // 1) 拉数据
    const rule = input.rule_id ? await loadRule(client, input.rule_id) : null;
    const versions = input.rule_id
      ? await loadVersions(client, input.rule_id, input.from_ts, input.to_ts)
      : [];
    const tickets = await loadTickets(client, versions.map((v) => v.id));
    const verify: VerifyChainDetailedResult = await verifyChainFiltered(client, {
      rule_id: input.rule_id,
      from_ts: input.from_ts,
      to_ts: input.to_ts,
    });

    // 2) 写 PDF
    const doc = new PDFDocument({ size: 'A4', margin: 50, compress: false, info: { Title: 'rx-policy-station Audit Report', Author: input.generator ?? 'rx-policy-station', Subject: 'Audit Report (rule history + signoff + chain verification)' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c as Buffer));

    // --- 报告头 ---
    doc.fillColor('#111').fontSize(20).text('rx-policy-station · Audit Report', { align: 'left' });
    doc.moveDown(0.3);
    doc.fillColor('#666').fontSize(10).text(`Generated: ${new Date().toISOString()}`);
    doc.text(`Generator: ${input.generator ?? 'system'}`);
    if (input.rule_id) doc.text(`Rule ID: ${input.rule_id}`);
    if (input.from_ts) doc.text(`From: ${input.from_ts}`);
    if (input.to_ts) doc.text(`To: ${input.to_ts}`);
    doc.moveDown(0.6);

    // --- 校验摘要 ---
    doc.fillColor('#111').fontSize(14).text('1. Chain Verification');
    doc.moveDown(0.2);
    doc
      .fillColor(verify.ok ? '#0a7' : '#c33')
      .fontSize(11)
      .text(verify.ok ? 'OK - chain is consistent' : `BROKEN - ${verify.reason ?? 'unknown'}`);
    doc.fillColor('#333').fontSize(10).text(`Range events: ${verify.range_total}`);
    doc.text(`Total events in DB: ${verify.total_in_db}`);
    if (!verify.ok) doc.text(`First bad event: ${verify.first_bad_id}`);
    doc.moveDown(0.5);

    // --- 规则元信息 ---
    if (rule) {
      doc.fillColor('#111').fontSize(14).text('2. Rule Definition');
      doc.moveDown(0.2);
      doc.fillColor('#333').fontSize(10);
      kv(doc, 'ID:', rule.id, 50);
      kv(doc, 'Name:', rule.name, 50);
      kv(doc, 'Category:', rule.category, 50);
      kv(doc, 'Severity:', rule.severity, 50);
      kv(doc, 'Knowledge:', `${rule.knowledge_source} ${rule.knowledge_version}`, 50);
      kv(doc, 'Created:', rule.created_at, 50);
      doc.moveDown(0.5);
    }

    // --- 版本历史 ---
    doc.fillColor('#111').fontSize(14).text(`3. Rule Versions (${versions.length})`);
    doc.moveDown(0.2);
    if (versions.length === 0) {
      doc.fillColor('#666').fontSize(10).text('(no versions in range)');
    } else {
      for (const v of versions) {
        doc.fillColor('#333').fontSize(10);
        kv(doc, 'Hash:', shortHash(v.version_hash, 16), 50);
        kv(doc, 'State:', v.state, 50);
        kv(doc, 'Author:', v.author, 50);
        kv(doc, 'Message:', v.message ?? '-', 50);
        kv(doc, 'Created:', v.created_at, 50);
        doc.moveDown(0.3);
      }
    }
    doc.moveDown(0.4);

    // --- 签核人 ---
    doc.fillColor('#111').fontSize(14).text(`4. Signoff Tickets (${tickets.length})`);
    doc.moveDown(0.2);
    if (tickets.length === 0) {
      doc.fillColor('#666').fontSize(10).text('(no tickets in range)');
    } else {
      for (const t of tickets) {
        doc.fillColor('#333').fontSize(10);
        kv(doc, 'Ticket:', shortHash(t.id, 12), 50);
        kv(doc, 'Requester:', t.requester, 50);
        kv(doc, 'Reviewer:', t.reviewer ?? '-', 50);
        kv(doc, 'State:', t.state, 50);
        kv(doc, 'Signed at:', t.signed_at ?? '-', 50);
        kv(doc, 'HMAC:', shortHash(t.signature_hmac, 16), 50);
        doc.moveDown(0.3);
      }
    }
    doc.moveDown(0.4);

    // --- 触发统计 ---
    doc.fillColor('#111').fontSize(14).text('5. Action Counts');
    doc.moveDown(0.2);
    const entries = Object.entries(verify.action_counts).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      doc.fillColor('#666').fontSize(10).text('(no events in range)');
    } else {
      for (const [action, count] of entries) {
        doc.fillColor('#333').fontSize(10);
        kv(doc, `${action}:`, String(count), 50);
      }
    }
    doc.moveDown(0.5);

    // --- 报告尾 ---
    doc
      .fillColor('#999')
      .fontSize(8)
      .text(
        'This report is generated by rx-policy-station. The JSON-LD bundle is the canonical source of truth.',
        { align: 'center' },
      );

    doc.end();

    return new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
  });
}
