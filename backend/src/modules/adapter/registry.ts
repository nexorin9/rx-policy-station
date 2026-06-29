/**
 * rx-policy-station · backend/modules/adapter · registry
 *
 * 适配器注册中心（CRUD + 心跳 + 审计）。
 * 数据契约：与 migrations/001_init.sql 中 adapter_registration 对齐。
 *
 * 设计要点：
 *   - 凭证引用：仅存路径/URI，不存明文（与 .env / vault 解耦）
 *   - 唯一约束：(vendor, protocol, endpoint) — 防止重复注册同厂商同协议同端点
 *   - 每次注册 / 心跳均同步追加 audit_event，便于审计追溯
 *   - status 字段在此模块保留 DB 原始值（offline / disabled），由 status.ts 聚合 online/degraded/offline
 */

import type { PoolClient } from 'pg';
import { appendAuditEvent } from '../storage/audit';
import type {
  AdapterProtocol,
  AdapterRow,
  AdapterStatus,
  RegisterAdapterInput,
  HeartbeatInput,
} from './types';

/** 协议枚举合法性校验（防止 SQL 注入枚举） */
const VALID_PROTOCOLS: ReadonlyArray<AdapterProtocol> = ['fhir', 'proprietary', 'hl7v2', 'webhook'];

/** 注册入参校验 */
function validateRegisterInput(input: RegisterAdapterInput): string | null {
  if (!input.vendor || input.vendor.trim().length === 0) return 'vendor is required';
  if (!VALID_PROTOCOLS.includes(input.protocol)) {
    return `protocol must be one of ${VALID_PROTOCOLS.join(', ')}`;
  }
  if (!input.endpoint || !/^https?:\/\//i.test(input.endpoint)) {
    return 'endpoint must be a valid http(s) URL';
  }
  return null;
}

/** 创建适配器注册记录 + 审计 */
export async function registerAdapter(
  client: PoolClient,
  input: RegisterAdapterInput,
  ctx: { actor: string },
): Promise<AdapterRow> {
  const err = validateRegisterInput(input);
  if (err) throw new Error(`invalid adapter registration: ${err}`);

  // 唯一约束 (vendor, protocol, endpoint) 由 DB 兜底；此处不重复 INSERT 试错
  const r = await client.query<AdapterRow>(
    `INSERT INTO adapter_registration
       (vendor, protocol, endpoint, credentials_ref, status, enabled)
     VALUES ($1, $2, $3, $4, 'offline', $5)
     RETURNING id, vendor, protocol, endpoint, credentials_ref,
               last_heartbeat, last_pulled_version, status, enabled,
               created_at, updated_at`,
    [
      input.vendor.trim(),
      input.protocol,
      input.endpoint.trim(),
      input.credentials_ref ?? null,
      input.enabled ?? true,
    ],
  );
  const row = r.rows[0]!;

  await appendAuditEvent(client, {
    actor: ctx.actor,
    action: 'adapter.registered',
    rule_id: null,
    version_hash: null,
    payload: {
      adapter_id: row.id,
      vendor: row.vendor,
      protocol: row.protocol,
      endpoint: row.endpoint,
      credentials_ref: row.credentials_ref, // 仅引用，明文由 secret manager 管理
      enabled: row.enabled,
    },
  });

  return row;
}

/** 按 id 读取 */
export async function getAdapter(
  client: PoolClient,
  id: string,
): Promise<AdapterRow | null> {
  const r = await client.query<AdapterRow>(
    `SELECT id, vendor, protocol, endpoint, credentials_ref,
            last_heartbeat, last_pulled_version, status, enabled,
            created_at, updated_at
       FROM adapter_registration WHERE id = $1 LIMIT 1`,
    [id],
  );
  return r.rows[0] ?? null;
}

/** 列出所有（可按 protocol / enabled 过滤） */
export async function listAdapters(
  client: PoolClient,
  filters: { protocol?: AdapterProtocol; enabled?: boolean } = {},
): Promise<AdapterRow[]> {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (filters.protocol) {
    params.push(filters.protocol);
    conds.push(`protocol = $${params.length}`);
  }
  if (filters.enabled !== undefined) {
    params.push(filters.enabled);
    conds.push(`enabled = $${params.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const r = await client.query<AdapterRow>(
    `SELECT id, vendor, protocol, endpoint, credentials_ref,
            last_heartbeat, last_pulled_version, status, enabled,
            created_at, updated_at
       FROM adapter_registration ${where}
       ORDER BY created_at DESC`,
    params,
  );
  return r.rows;
}

/** 删除（注销）适配器 */
export async function deleteAdapter(
  client: PoolClient,
  id: string,
  ctx: { actor: string },
): Promise<boolean> {
  const existing = await getAdapter(client, id);
  if (!existing) return false;
  await client.query(`DELETE FROM adapter_registration WHERE id = $1`, [id]);
  await appendAuditEvent(client, {
    actor: ctx.actor,
    action: 'adapter.offline', // 复用 enum；语义：注销（offline）
    rule_id: null,
    version_hash: null,
    payload: {
      adapter_id: id,
      vendor: existing.vendor,
      protocol: existing.protocol,
      endpoint: existing.endpoint,
      reason: 'unregistered',
    },
  });
  return true;
}

/** 心跳：刷新 last_heartbeat + status；适配器可同时声明 last_pulled_version */
export async function heartbeat(
  client: PoolClient,
  id: string,
  input: HeartbeatInput = {},
  ctx: { actor: string },
): Promise<AdapterRow | null> {
  const existing = await getAdapter(client, id);
  if (!existing) return null;
  if (!existing.enabled) {
    throw new Error(`adapter disabled: ${id}`);
  }

  // 心跳成功 → DB 状态写为 'offline'（聚合层会在 status.ts 中按 last_heartbeat 推导 online/degraded/offline）
  // 这里 status 列主要承载「disabled / 主动设置」语义，运行态状态由 status.ts 计算
  const r = await client.query<AdapterRow>(
    `UPDATE adapter_registration
       SET last_heartbeat = NOW(),
           last_pulled_version = COALESCE($2, last_pulled_version),
           status = 'offline'
       WHERE id = $1
       RETURNING id, vendor, protocol, endpoint, credentials_ref,
                 last_heartbeat, last_pulled_version, status, enabled,
                 created_at, updated_at`,
    [id, input.last_pulled_version ?? null],
  );
  const row = r.rows[0]!;

  await appendAuditEvent(client, {
    actor: ctx.actor,
    action: 'adapter.heartbeat',
    rule_id: null,
    version_hash: null,
    payload: {
      adapter_id: id,
      vendor: row.vendor,
      protocol: row.protocol,
      endpoint: row.endpoint,
      last_pulled_version: row.last_pulled_version,
      meta: input.meta ?? null,
    },
  });

  return row;
}

/** 列出所有 enabled 适配器（用于 publisher 推送） */
export async function listEnabledAdapters(
  client: PoolClient,
): Promise<AdapterRow[]> {
  const r = await client.query<AdapterRow>(
    `SELECT id, vendor, protocol, endpoint, credentials_ref,
            last_heartbeat, last_pulled_version, status, enabled,
            created_at, updated_at
       FROM adapter_registration
       WHERE enabled = TRUE
       ORDER BY created_at ASC`,
  );
  return r.rows;
}

/** 设置 enabled / disabled（不影响 DB status 列） */
export async function setEnabled(
  client: PoolClient,
  id: string,
  enabled: boolean,
  ctx: { actor: string },
): Promise<AdapterRow | null> {
  const status: AdapterStatus = enabled ? 'offline' : 'disabled';
  const r = await client.query<AdapterRow>(
    `UPDATE adapter_registration
       SET enabled = $2, status = $3
       WHERE id = $1
       RETURNING id, vendor, protocol, endpoint, credentials_ref,
                 last_heartbeat, last_pulled_version, status, enabled,
                 created_at, updated_at`,
    [id, enabled, status],
  );
  const row = r.rows[0] ?? null;
  if (row) {
    await appendAuditEvent(client, {
      actor: ctx.actor,
      action: enabled ? 'adapter.registered' : 'adapter.offline',
      rule_id: null,
      version_hash: null,
      payload: {
        adapter_id: id,
        vendor: row.vendor,
        protocol: row.protocol,
        endpoint: row.endpoint,
        reason: enabled ? 're-enabled' : 'disabled',
      },
    });
  }
  return row;
}