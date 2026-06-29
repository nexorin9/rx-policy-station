/**
 * rx-policy-station · backend/modules/audit/bundle
 *
 * JSON-LD 自检包导出 / 验证双向 API（任务 13）：
 *  - exportBundle({ from_ts, to_ts, rule_ids[] }) → JSON-LD bundle（含 manifest hash + HMAC 签名）
 *  - verifyBundle(bundle) → { ok, errors[] }
 *
 * 内容：
 *  - 范围内 audit_event 全部
 *  - 关联的 rule_definition（按 rule_ids 过滤 / 或由 audit_event 推出 rule_id 集合）
 *  - 关联的 rule_version（按 audit_event.version_hash 去重）
 *  - 关联的 signoff_ticket（按 audit_event.version_hash 关联的 version_id 集合）
 *
 * 拒绝 SQLite/Excel 等其他格式，强制 JSON-LD（飞检 / 医保对账行业惯例）。
 */
import type { PoolClient } from 'pg';
import {
  buildJsonLdBundle,
  verifyJsonLdBundle,
  type JsonLdAuditBundle,
} from './jsonld';
import { withClient } from '../storage/db';

export interface ExportBundleInput {
  from_ts?: string;
  to_ts?: string;
  rule_ids?: string[];
  /** 显式限制版本哈希集合；不传则由 audit_event 推算 */
  version_hashes?: string[];
  bundle_id?: string;
}

export interface BundleRange {
  from_ts: string | null;
  to_ts: string | null;
  rule_ids: string[];
  range_total: number;
  total_in_db: number;
}

/** 取 audit_event 范围内的关联 rule_id / version_hash 集合（去重） */
async function fetchRelatedIds(
  client: PoolClient,
  input: ExportBundleInput,
): Promise<{ ruleIds: string[]; versionHashes: string[] }> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (input.from_ts) {
    params.push(input.from_ts);
    clauses.push(`ts >= $${params.length}`);
  }
  if (input.to_ts) {
    params.push(input.to_ts);
    clauses.push(`ts <= $${params.length}`);
  }
  if (input.rule_ids && input.rule_ids.length > 0) {
    params.push(input.rule_ids);
    clauses.push(`rule_id = ANY($${params.length}::uuid[])`);
  }
  if (input.version_hashes && input.version_hashes.length > 0) {
    params.push(input.version_hashes);
    clauses.push(`version_hash = ANY($${params.length}::text[])`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const r = await client.query<{ rule_id: string | null; version_hash: string | null }>(
    `SELECT DISTINCT rule_id, version_hash FROM audit_event ${where}`,
    params,
  );
  const ruleIds = Array.from(new Set(r.rows.map((x) => x.rule_id).filter((x): x is string => !!x)));
  const versionHashes = Array.from(
    new Set(r.rows.map((x) => x.version_hash).filter((x): x is string => !!x)),
  );
  return { ruleIds, versionHashes };
}

/** 把 DB 行映射为 JSON-LD 节点（每行包 @type + @id） */
function mapEventRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    '@id': `urn:rxps:audit_event:${row.id}`,
    '@type': 'rxps:audit_event',
    id: row.id,
    ts: row.ts,
    actor: row.actor,
    action: row.action,
    rule_id: row.rule_id ?? null,
    version_hash: row.version_hash ?? null,
    prev_hash: row.prev_hash ?? null,
    payload_sha256: row.payload_sha256,
    signature: row.signature,
    payload: row.payload,
  };
}

function mapRuleRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    '@id': `urn:rxps:rule_definition:${row.id}`,
    '@type': 'rxps:rule_definition',
    id: row.id,
    name: row.name,
    category: row.category,
    severity: row.severity,
    target_codes: row.target_codes,
    target_departments: row.target_departments,
    knowledge_source: row.knowledge_source,
    knowledge_version: row.knowledge_version,
    effective_from: row.effective_from ?? null,
    effective_to: row.effective_to ?? null,
    requires_signoff: row.requires_signoff,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapVersionRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    '@id': `urn:rxps:rule_version:${row.id}`,
    '@type': 'rxps:rule_version',
    id: row.id,
    rule_id: row.rule_id,
    version_hash: row.version_hash,
    content_address: row.content_address,
    parent_hashes: row.parent_hashes,
    state: row.state,
    author: row.author,
    reviewer: row.reviewer ?? null,
    message: row.message,
    body: row.body,
    created_at: row.created_at,
  };
}

function mapTicketRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    '@id': `urn:rxps:signoff_ticket:${row.id}`,
    '@type': 'rxps:signoff_ticket',
    id: row.id,
    version_id: row.version_id,
    requester: row.requester,
    reviewer: row.reviewer ?? null,
    state: row.state,
    comment: row.comment ?? null,
    signed_at: row.signed_at ?? null,
    signature_hmac: row.signature_hmac ?? null,
    created_at: row.created_at,
  };
}

/**
 * 导出 JSON-LD 自检包（端到端 API）。
 * - 自动从 audit_event 推算 rule_id / version_hash 关联集
 * - 同时拉取 rule_definition / rule_version / signoff_ticket 节点
 * - 锚定 manifest hash + HMAC 签名
 */
export async function exportBundle(
  input: ExportBundleInput = {},
): Promise<JsonLdAuditBundle> {
  return withClient(async (client) => {
    // 1) 取全链总数
    const totalRow = await client.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM audit_event`);
    const total_in_db = Number(totalRow.rows[0]?.c ?? '0');

    // 2) 推算关联 id 集合
    const { ruleIds, versionHashes } = await fetchRelatedIds(client, input);

    // 3) 拉取范围内 audit_event 全部
    const eventClauses: string[] = [];
    const eventParams: unknown[] = [];
    if (input.from_ts) {
      eventParams.push(input.from_ts);
      eventClauses.push(`ts >= $${eventParams.length}`);
    }
    if (input.to_ts) {
      eventParams.push(input.to_ts);
      eventClauses.push(`ts <= $${eventParams.length}`);
    }
    if (ruleIds.length > 0) {
      eventParams.push(ruleIds);
      eventClauses.push(`rule_id = ANY($${eventParams.length}::uuid[])`);
    } else if (input.rule_ids && input.rule_ids.length > 0) {
      eventParams.push(input.rule_ids);
      eventClauses.push(`rule_id = ANY($${eventParams.length}::uuid[])`);
    }
    if (input.version_hashes && input.version_hashes.length > 0) {
      eventParams.push(input.version_hashes);
      eventClauses.push(`version_hash = ANY($${eventParams.length}::text[])`);
    }
    const eventWhere = eventClauses.length ? `WHERE ${eventClauses.join(' AND ')}` : '';
    const eventRows = await client.query<Record<string, unknown>>(
      `SELECT id, ts, actor, action, rule_id, version_hash, prev_hash, payload_sha256, signature, payload
         FROM audit_event
         ${eventWhere}
         ORDER BY id ASC`,
      eventParams,
    );

    // 4) 拉取 rule_definition / rule_version / signoff_ticket 节点
    const ruleRows = ruleIds.length
      ? await client.query<Record<string, unknown>>(
          `SELECT * FROM rule_definition WHERE id = ANY($1::uuid[])`,
          [ruleIds],
        )
      : { rows: [] as Record<string, unknown>[] };

    const versionRows = versionHashes.length
      ? await client.query<Record<string, unknown>>(
          `SELECT * FROM rule_version WHERE version_hash = ANY($1::text[])`,
          [versionHashes],
        )
      : { rows: [] as Record<string, unknown>[] };

    // 找 signoff_ticket：按 version_id（v.id）联查
    let ticketRows: { rows: Record<string, unknown>[] } = { rows: [] };
    if (versionRows.rows.length > 0) {
      const versionIds = versionRows.rows.map((v) => v.id);
      ticketRows = await client.query<Record<string, unknown>>(
        `SELECT * FROM signoff_ticket WHERE version_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [versionIds],
      );
    }

    // 5) 映射为 JSON-LD 节点
    const graph: Record<string, unknown>[] = [
      ...eventRows.rows.map(mapEventRow),
      ...ruleRows.rows.map(mapRuleRow),
      ...versionRows.rows.map(mapVersionRow),
      ...ticketRows.rows.map(mapTicketRow),
    ];

    const range: BundleRange = {
      from_ts: input.from_ts ?? null,
      to_ts: input.to_ts ?? null,
      rule_ids: ruleIds,
      range_total: eventRows.rows.length,
      total_in_db,
    };

    return buildJsonLdBundle(graph, { range, bundle_id: input.bundle_id });
  });
}

/** 校验 JSON-LD bundle 是否自洽（manifest hash + 签名 + 内部 prev_hash 链） */
export function verifyBundle(bundle: JsonLdAuditBundle): { ok: boolean; errors: string[] } {
  return verifyJsonLdBundle(bundle);
}
