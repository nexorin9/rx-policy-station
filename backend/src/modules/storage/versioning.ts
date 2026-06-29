/**
 * rx-policy-station · backend/modules/storage/versioning
 * 内容寻址 + 不可变版本提交 + 父指针链表。
 *
 * 核心数据契约（与 migrations/001_init.sql 对齐）：
 *   rule_version:
 *     version_hash      SHA-256 hex (与 body + parent_hashes 绑定, 即 content_address)
 *     content_address   SHA-256 hex (与 body 自身绑定, 用于「同 body 不同历史」去重)
 *     parent_hashes     JSONB 字符串数组 (支持 merge / fork)
 *     body              JSONB
 *     state             rule_state enum
 *
 * 设计要点：
 *   - **不可变**：rule_version 一旦 INSERT 即不可 UPDATE / DELETE (DB trigger 兜底)
 *   - **同步审计**：createVersion 在同一事务内追加 audit_event 'rule.version.created'
 *   - **幂等**：若 (rule_id, version_hash) 已存在则直接返回已存在记录（避免重写）
 */
import { contentAddress } from '@rxps/shared';
import type { PoolClient } from 'pg';
import { appendAuditEvent } from './audit';

export type RuleState = 'draft' | 'testing' | 'active' | 'retired';

export interface RuleVersionRow {
  id: string;
  rule_id: string;
  version_hash: string;
  content_address: string;
  parent_hashes: string[];
  body: Record<string, unknown>;
  state: RuleState;
  author: string;
  reviewer: string | null;
  message: string | null;
  created_at: string;
}

export interface CreateVersionInput {
  rule_id: string;
  body: Record<string, unknown>;
  /** 父版本哈希数组；省略则取该 rule 当前 active 版本作为父；全新规则传空数组 */
  parent_hashes?: string[];
  author: string;
  message?: string | null;
  state?: RuleState;
  reviewer?: string | null;
  /** 跳过 audit_event（仅在测试或迁移期使用） */
  skip_audit?: boolean;
}

export interface CreateVersionResult {
  version_hash: string;
  content_address: string;
  parent_hashes: string[];
  state: RuleState;
  audit_event_id?: number;
  /** true 表示数据库中已存在同 (rule_id, version_hash)，本次为幂等命中 */
  idempotent_hit: boolean;
}

/** 规范化 parent_hashes：去重 + 字典序排序（保证同语义 → 同 hash） */
function normalizeParentHashes(input: string[] | undefined, currentActive: string | null): string[] {
  const set = new Set<string>(input ?? (currentActive ? [currentActive] : []));
  return Array.from(set).sort();
}

/** 父哈希数组规范化后参与 content_address 计算（让「同 body + 同父 → 同 hash」） */
function computeVersionHash(args: {
  body: Record<string, unknown>;
  parent_hashes: string[];
  rule_id: string;
  author: string;
  message: string | null;
  state: RuleState;
}): string {
  // 将所有影响「语义」的字段纳入 hash：body + 父链 + rule_id + author + message + state
  return contentAddress({
    rule_id: args.rule_id,
    author: args.author,
    message: args.message,
    state: args.state,
    body: args.body,
    parent_hashes: args.parent_hashes,
  });
}

/** 提交一个新版本（不可变 + 同步审计） */
export async function createVersion(
  client: PoolClient,
  input: CreateVersionInput,
): Promise<CreateVersionResult> {
  const state: RuleState = input.state ?? 'draft';

  // 1) 取当前 active 版本作为默认父（仅当 caller 未显式传 parent_hashes）
  const activeRow = await client.query<{ version_hash: string }>(
    `SELECT version_hash FROM rule_version
       WHERE rule_id = $1 AND state = 'active' LIMIT 1`,
    [input.rule_id],
  );
  const currentActive = activeRow.rows[0]?.version_hash ?? null;

  const parent_hashes = normalizeParentHashes(input.parent_hashes, currentActive);

  // 2) 计算 content_address（仅与 body 绑定） + version_hash（绑定 body + 父链 + 元数据）
  const caddr = contentAddress(input.body);
  const vhash = computeVersionHash({
    body: input.body,
    parent_hashes,
    rule_id: input.rule_id,
    author: input.author,
    message: input.message ?? null,
    state,
  });

  // 3) 幂等：已存在则直接返回
  const existing = await client.query<{ state: RuleState; parent_hashes: string[] }>(
    `SELECT state, parent_hashes FROM rule_version
       WHERE rule_id = $1 AND version_hash = $2 LIMIT 1`,
    [input.rule_id, vhash],
  );
  if (existing.rows.length > 0) {
    return {
      version_hash: vhash,
      content_address: caddr,
      parent_hashes: existing.rows[0]!.parent_hashes,
      state: existing.rows[0]!.state,
      idempotent_hit: true,
    };
  }

  // 4) INSERT（DB 触发器禁止 UPDATE / DELETE）
  await client.query(
    `INSERT INTO rule_version
       (rule_id, version_hash, content_address, parent_hashes, body, state, author, reviewer, message)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9)`,
    [
      input.rule_id,
      vhash,
      caddr,
      JSON.stringify(parent_hashes),
      JSON.stringify(input.body),
      state,
      input.author,
      input.reviewer ?? null,
      input.message ?? null,
    ],
  );

  // 5) 同步追加 audit_event（除显式 skip_audit）
  let audit_event_id: number | undefined;
  if (!input.skip_audit) {
    const audit = await appendAuditEvent(client, {
      actor: input.author,
      action: 'rule.version.created',
      rule_id: input.rule_id,
      version_hash: vhash,
      payload: {
        content_address: caddr,
        parent_hashes,
        state,
        message: input.message ?? null,
        body_keys: Object.keys(input.body).sort(),
      },
    });
    audit_event_id = audit.id;
  }

  return {
    version_hash: vhash,
    content_address: caddr,
    parent_hashes,
    state,
    audit_event_id,
    idempotent_hit: false,
  };
}

/** 按 version_hash 读取（精确） */
export async function getVersion(
  client: PoolClient,
  version_hash: string,
): Promise<RuleVersionRow | null> {
  const r = await client.query<RuleVersionRow>(
    `SELECT id, rule_id, version_hash, content_address, parent_hashes, body, state, author, reviewer, message, created_at
       FROM rule_version WHERE version_hash = $1 LIMIT 1`,
    [version_hash],
  );
  if (r.rows.length === 0) return null;
  return r.rows[0]!;
}

/** 列出某 rule 的全部版本（按 created_at DESC） */
export async function listVersions(
  client: PoolClient,
  rule_id: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<RuleVersionRow[]> {
  const limit = opts.limit ?? 100;
  const offset = opts.offset ?? 0;
  const r = await client.query<RuleVersionRow>(
    `SELECT id, rule_id, version_hash, content_address, parent_hashes, body, state, author, reviewer, message, created_at
       FROM rule_version
       WHERE rule_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
    [rule_id, limit, offset],
  );
  return r.rows;
}

/** 获取某 rule 当前 active 版本（每个 rule 至多 1 个 active） */
export async function getActiveVersion(
  client: PoolClient,
  rule_id: string,
): Promise<RuleVersionRow | null> {
  const r = await client.query<RuleVersionRow>(
    `SELECT id, rule_id, version_hash, content_address, parent_hashes, body, state, author, reviewer, message, created_at
       FROM rule_version
       WHERE rule_id = $1 AND state = 'active'
       ORDER BY created_at DESC
       LIMIT 1`,
    [rule_id],
  );
  return r.rows[0] ?? null;
}
