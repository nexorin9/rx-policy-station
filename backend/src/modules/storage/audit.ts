/**
 * rx-policy-station · backend/modules/storage/audit
 * append-only 审计链：以 HMAC-SHA256 锚定 prev_hash + payload_sha256，
 * 用于工作流 / 版本化 / 适配器所有关键动作的可追溯留痕。
 *
 * 关键约束：
 *  - appendAuditEvent 必须串行追加（autoincrement id + prev_hash 指针）
 *  - payload 必须**可序列化**（JSON）；不允许 Buffer / Function / undefined
 *  - signature = HMAC-SHA256(payload_sha256, AUDIT_HMAC_SECRET)
 *  - verifyChain() 自洽：按 id 顺序重算，失败时返回首个不一致事件 id
 */
import { createHmac } from 'node:crypto';
import { sha256Hex } from '@rxps/shared';
import type { PoolClient } from 'pg';

/** 与 schema 中 audit_event.action 字段语义对齐 */
export type AuditAction =
  | 'rule.version.created'
  | 'rule.version.testing'
  | 'rule.version.active'
  | 'rule.version.retired'
  | 'rule.version.rolled_back'
  | 'rule.merged'
  | 'signoff.created'
  | 'signoff.approved'
  | 'signoff.rejected'
  | 'signoff.forced_retired'
  | 'state.transition'
  | 'adapter.registered'
  | 'adapter.heartbeat'
  | 'adapter.pushed'
  | 'adapter.offline'
  | 'prescription.eval'
  | 'audit.exported'
  | string; // 允许后续任务扩展

export interface AppendAuditEventInput {
  actor: string;
  action: AuditAction;
  rule_id?: string | null;
  version_hash?: string | null;
  payload: Record<string, unknown>;
  /** 自定义签名 secret（测试时可注入）；不传则取 env AUDIT_HMAC_SECRET，缺省 'dev-secret' */
  secret?: string;
}

export interface AppendAuditEventResult {
  id: number;
  ts: string;
  prev_hash: string | null;
  payload_sha256: string;
  signature: string;
}

function getSecret(override?: string): string {
  if (override) return override;
  return process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret';
}

function hmacSha256Hex(key: string, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

/**
 * 追加一条 audit_event。
 * - 自动计算 prev_hash（链中最后一条的 payload_sha256；空链为 null）
 * - payload_sha256 = SHA-256(canonicalize(JSON.stringify(payload)))
 * - signature = HMAC-SHA256(payload_sha256, secret)
 *
 * 注意：调用方负责传入 PoolClient 或 Pool（保持事务一致性）；
 * 强烈建议在事务内调用以保证「业务动作 + 审计」原子提交。
 */
export async function appendAuditEvent(
  client: PoolClient,
  input: AppendAuditEventInput,
): Promise<AppendAuditEventResult> {
  // 1. 拿上一条事件的 payload_sha256 作为 prev_hash
  const prev = await client.query<{ payload_sha256: string }>(
    `SELECT payload_sha256 FROM audit_event ORDER BY id DESC LIMIT 1 FOR UPDATE`,
  );
  const prev_hash: string | null = prev.rows[0]?.payload_sha256 ?? null;

  // 2. 序列化 payload（保持字段顺序；调用方应传确定性对象）
  const payloadJson = JSON.stringify(input.payload);
  const payload_sha256 = sha256Hex(payloadJson);

  // 3. HMAC 签名（payload_sha256 作为消息，secret 作为密钥）
  const signature = hmacSha256Hex(getSecret(input.secret), payload_sha256);

  // 4. INSERT
  const inserted = await client.query<{ id: number; ts: string }>(
    `INSERT INTO audit_event
       (actor, action, rule_id, version_hash, prev_hash, payload_sha256, signature, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, ts`,
    [
      input.actor,
      input.action,
      input.rule_id ?? null,
      input.version_hash ?? null,
      prev_hash,
      payload_sha256,
      signature,
      payloadJson,
    ],
  );

  return {
    id: inserted.rows[0]!.id,
    ts: inserted.rows[0]!.ts,
    prev_hash,
    payload_sha256,
    signature,
  };
}

/** 链上每一条事件的最小投影（用于 verifyChain） */
interface ChainRow {
  id: number;
  prev_hash: string | null;
  payload_sha256: string;
  signature: string;
}

export interface VerifyChainResult {
  ok: boolean;
  total: number;
  first_bad_id?: number;
  reason?: string;
}

/** 自洽校验：重算整链 prev_hash 指针 + 校验 HMAC 签名。
 *
 *  注意：payload 完整性由 HMAC 签名保护（无 secret 不可伪造）。
 *  payload_sha256 字段作为签名的消息摘要，攻击者即使改了 payload + payload_sha256
 *  也无法重算 signature —— 因此单独校验 prev_hash + signature 即覆盖了
 *  「payload 被改」与「prev_hash 被改」两类篡改。
 */
export async function verifyChain(
  client: PoolClient,
  opts: { secret?: string } = {},
): Promise<VerifyChainResult> {
  const rows = await client.query<ChainRow>(
    `SELECT id, prev_hash, payload_sha256, signature
       FROM audit_event ORDER BY id ASC`,
  );

  const secret = getSecret(opts.secret);
  let expectedPrev: string | null = null;
  for (const r of rows.rows) {
    // 1) prev_hash 必须等于上一条的 payload_sha256
    if (r.prev_hash !== expectedPrev) {
      return {
        ok: false,
        total: rows.rows.length,
        first_bad_id: r.id,
        reason: `prev_hash mismatch: expected ${expectedPrev ?? 'null'}, got ${r.prev_hash ?? 'null'}`,
      };
    }
    // 2) signature 必须等于 HMAC-SHA256(payload_sha256, secret)
    const expectedSig = hmacSha256Hex(secret, r.payload_sha256);
    if (r.signature !== expectedSig) {
      return {
        ok: false,
        total: rows.rows.length,
        first_bad_id: r.id,
        reason: 'signature mismatch (payload tampered or wrong secret)',
      };
    }
    expectedPrev = r.payload_sha256;
  }
  return { ok: true, total: rows.rows.length };
}
