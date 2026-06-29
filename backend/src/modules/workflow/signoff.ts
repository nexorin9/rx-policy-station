/**
 * rx-policy-station · workflow/signoff
 *
 * 签核工单（signoff_ticket）状态机：
 *   pending → approved | rejected | forced_retired
 *
 * 设计要点：
 *   - 每个 version_id 至多 1 个 pending（DB 唯一部分索引兜底）
 *   - rejected 后允许 author 重新 createTicket（version_id 上多张历史工单）
 *   - HMAC-SHA256 签名：signer + ts + version_hash 共同入签
 *   - 每次状态变更同步追加 audit_event 'signoff.{created,approved,rejected,forced_retired}'
 *
 * 副作用：
 *   - approve() 触发 testing→active 状态机转换（state-machine.ts 联调）
 *   - forceRetire() 触发 active→retired（信息科强制下线）
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { appendAuditEvent } from '../storage/audit';
import { WorkflowError } from './errors';
import { transition, ActorContext } from './state-machine';

export type SignoffState = 'pending' | 'approved' | 'rejected' | 'forced_retired';

export interface SignoffTicket {
  id: string;
  version_id: string;
  requester: string;
  reviewer: string | null;
  state: SignoffState;
  comment: string | null;
  signed_at: string | null;
  signature_hmac: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateTicketInput {
  version_id: string;
  requester: string;
  comment?: string;
}

/** 计算工单 HMAC 签名（signer + ts + version_hash） */
function computeSignature(args: { signer: string; ts: string; version_hash: string; secret: string }): string {
  const msg = `${args.signer}|${args.ts}|${args.version_hash}`;
  return createHmac('sha256', args.secret).update(msg, 'utf8').digest('hex');
}

/**
 * 校验工单签名：使用 (signer, ts, version_hash, secret) 重算 HMAC，与签名 hex 等值比较
 *
 * 用例：
 *   - tamper test：篡改任一字段（signer / ts / version_hash）或换 secret，校验应失败
 *   - 飞检回放：审计员拿到 ticket 时可独立验证签名合法性（无需信任服务端）
 *
 * 注意：使用 timingSafeEqual 防计时攻击；签名长度必须为 64 字节 hex，否则直接 false。
 */
export function verifySignature(args: {
  signer: string;
  ts: string;
  version_hash: string;
  secret: string;
  signature: string;
}): boolean {
  if (typeof args.signature !== 'string' || args.signature.length !== 64) {
    return false;
  }
  const expected = computeSignature({
    signer: args.signer,
    ts: args.ts,
    version_hash: args.version_hash,
    secret: args.secret,
  });
  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(args.signature, 'hex');
  if (expectedBuf.length !== actualBuf.length) return false;
  // 长度相等时（都 32 字节）使用 timingSafeEqual
  return timingSafeEqual(expectedBuf, actualBuf);
}

function getSecret(): string {
  return process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret';
}

/** 新建一张 pending 工单（幂等：同 version_id 若已有 pending 则拒绝） */
export async function createTicket(
  client: PoolClient,
  input: CreateTicketInput,
): Promise<SignoffTicket> {
  // 1. 校验 version 存在
  const v = await client.query<{ id: string; version_hash: string; rule_id: string; state: string }>(
    `SELECT id, version_hash, rule_id, state FROM rule_version WHERE id = $1 LIMIT 1`,
    [input.version_id],
  );
  if (v.rows.length === 0) {
    throw new WorkflowError({
      code: 'VERSION_NOT_FOUND',
      message: `rule_version not found: ${input.version_id}`,
    });
  }
  const version = v.rows[0]!;

  // 2. 状态检查：testing / active / draft 允许发起签核
  //    - testing→active：常规签核
  //    - active→retired：信息科强制下线（forceRetire 路径）
  //    - draft→任何：起草期不必签（保留兼容性）
  //    retired 不允许再签（已退出工作流）
  if (version.state === 'retired') {
    throw new WorkflowError({
      code: 'INVALID_TICKET_STATE',
      message: `cannot create ticket for version in state 'retired'`,
      details: { version_id: version.id, state: version.state },
    });
  }

  // 3. INSERT（部分唯一索引兜底）
  try {
    const inserted = await client.query<SignoffTicket>(
      `INSERT INTO signoff_ticket (version_id, requester, state, comment)
       VALUES ($1, $2, 'pending', $3)
       RETURNING id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at`,
      [input.version_id, input.requester, input.comment ?? null],
    );
    const ticket = inserted.rows[0]!;

    // 4. 审计
    await appendAuditEvent(client, {
      actor: input.requester,
      action: 'signoff.created',
      rule_id: version.rule_id,
      version_hash: version.version_hash,
      payload: {
        ticket_id: ticket.id,
        version_id: ticket.version_id,
        requester: ticket.requester,
        comment: ticket.comment,
        version_state: version.state,
      },
    });

    return ticket;
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    if (msg.includes('uq_signoff_ticket_one_pending') || msg.includes('duplicate key')) {
      throw new WorkflowError({
        code: 'TICKET_PENDING_CONFLICT',
        message: 'a pending signoff_ticket already exists for this version_id',
        details: { version_id: input.version_id },
      });
    }
    throw e;
  }
}

/** approve：仅 pending 可 approve；触发 testing→active 状态机转换 */
export async function approve(
  client: PoolClient,
  args: {
    ticket_id: string;
    reviewer: string;
    secret?: string;
    actor_role?: 'signoff' | 'info';
  },
): Promise<{ ticket: SignoffTicket; transition: { from_state: string; to_state: string; audit_event_id: number } | null }> {
  const t = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE id = $1 LIMIT 1`,
    [args.ticket_id],
  );
  if (t.rows.length === 0) {
    throw new WorkflowError({ code: 'TICKET_NOT_FOUND', message: `ticket not found: ${args.ticket_id}` });
  }
  const ticket = t.rows[0]!;

  if (ticket.state !== 'pending') {
    throw new WorkflowError({
      code: 'INVALID_TICKET_STATE',
      message: `ticket in state '${ticket.state}' cannot be approved`,
      details: { ticket_id: ticket.id, state: ticket.state },
    });
  }

  // 1. 拿 version_hash（用于签名 + 审计）
  const v = await client.query<{ version_hash: string; rule_id: string }>(
    `SELECT version_hash, rule_id FROM rule_version WHERE id = $1 LIMIT 1`,
    [ticket.version_id],
  );
  if (v.rows.length === 0) {
    throw new WorkflowError({ code: 'VERSION_NOT_FOUND', message: 'version vanished' });
  }
  const { version_hash, rule_id } = v.rows[0]!;

  const ts = new Date().toISOString();
  const sig = computeSignature({
    signer: args.reviewer,
    ts,
    version_hash,
    secret: args.secret ?? getSecret(),
  });

  // 2. UPDATE ticket
  const updated = await client.query<SignoffTicket>(
    `UPDATE signoff_ticket
       SET state = 'approved', reviewer = $1, signed_at = $2, signature_hmac = $3
       WHERE id = $4
       RETURNING id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at`,
    [args.reviewer, ts, sig, args.ticket_id],
  );
  const newTicket = updated.rows[0]!;

  // 3. 审计
  await appendAuditEvent(client, {
    actor: args.reviewer,
    action: 'signoff.approved',
    rule_id,
    version_hash,
    payload: {
      ticket_id: newTicket.id,
      version_id: newTicket.version_id,
      reviewer: args.reviewer,
      signed_at: ts,
      signature_present: true,
    },
  });

  // 4. 联动状态机：仅当 version 在 testing 时才转 active；其它状态留作 noop / 等价保留
  let tr: { from_state: string; to_state: string; audit_event_id: number } | null = null;
  try {
    const actor: ActorContext = {
      actor: args.reviewer,
      role: args.actor_role === 'info' ? 'info' : 'signoff',
    };
    const result = await transition(client, {
      version_id: newTicket.version_id,
      to_state: 'active',
      actor,
      reason: `signoff approved: ${newTicket.id}`,
    });
    tr = { from_state: result.from_state, to_state: result.to_state, audit_event_id: result.audit_event_id };
  } catch (e: any) {
    if (e instanceof WorkflowError && e.code === 'TYPECHECK_FAILED') {
      // typecheck 失败不应阻断 approve（signoff 工单本身已闭环）；保留为待办
      tr = null;
    } else if (e instanceof WorkflowError && e.code === 'INVALID_TRANSITION') {
      // version 不在 testing 时 noop
      tr = null;
    } else {
      throw e;
    }
  }

  return { ticket: newTicket, transition: tr };
}

/** reject：仅 pending 可 reject；不联动状态机（version 仍在 testing） */
export async function reject(
  client: PoolClient,
  args: { ticket_id: string; reviewer: string; comment: string },
): Promise<SignoffTicket> {
  const t = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE id = $1 LIMIT 1`,
    [args.ticket_id],
  );
  if (t.rows.length === 0) {
    throw new WorkflowError({ code: 'TICKET_NOT_FOUND', message: `ticket not found: ${args.ticket_id}` });
  }
  const ticket = t.rows[0]!;

  if (ticket.state !== 'pending') {
    throw new WorkflowError({
      code: 'INVALID_TICKET_STATE',
      message: `ticket in state '${ticket.state}' cannot be rejected`,
      details: { ticket_id: ticket.id, state: ticket.state },
    });
  }

  // 1. 拿 version_hash（用于审计）
  const v = await client.query<{ version_hash: string; rule_id: string }>(
    `SELECT version_hash, rule_id FROM rule_version WHERE id = $1 LIMIT 1`,
    [ticket.version_id],
  );
  if (v.rows.length === 0) {
    throw new WorkflowError({ code: 'VERSION_NOT_FOUND', message: 'version vanished' });
  }
  const { version_hash, rule_id } = v.rows[0]!;

  // 2. UPDATE ticket
  const updated = await client.query<SignoffTicket>(
    `UPDATE signoff_ticket
       SET state = 'rejected', reviewer = $1, signed_at = NOW(), comment = COALESCE($2, comment)
       WHERE id = $3
       RETURNING id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at`,
    [args.reviewer, args.comment ?? null, args.ticket_id],
  );
  const newTicket = updated.rows[0]!;

  await appendAuditEvent(client, {
    actor: args.reviewer,
    action: 'signoff.rejected',
    rule_id,
    version_hash,
    payload: {
      ticket_id: newTicket.id,
      version_id: newTicket.version_id,
      reviewer: args.reviewer,
      comment: args.comment,
    },
  });

  return newTicket;
}

/** forceRetire：信息科强制下线；联动 active→retired 状态机 */
export async function forceRetire(
  client: PoolClient,
  args: { ticket_id: string; actor: string; comment?: string },
): Promise<{ ticket: SignoffTicket; transition: { from_state: string; to_state: string; audit_event_id: number } | null }> {
  const t = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE id = $1 LIMIT 1`,
    [args.ticket_id],
  );
  if (t.rows.length === 0) {
    throw new WorkflowError({ code: 'TICKET_NOT_FOUND', message: `ticket not found: ${args.ticket_id}` });
  }
  const ticket = t.rows[0]!;

  if (ticket.state !== 'pending') {
    throw new WorkflowError({
      code: 'INVALID_TICKET_STATE',
      message: `ticket in state '${ticket.state}' cannot be forced retired`,
      details: { ticket_id: ticket.id, state: ticket.state },
    });
  }

  const v = await client.query<{ version_hash: string; rule_id: string }>(
    `SELECT version_hash, rule_id FROM rule_version WHERE id = $1 LIMIT 1`,
    [ticket.version_id],
  );
  if (v.rows.length === 0) {
    throw new WorkflowError({ code: 'VERSION_NOT_FOUND', message: 'version vanished' });
  }
  const { version_hash, rule_id } = v.rows[0]!;

  const ts = new Date().toISOString();
  const sig = computeSignature({
    signer: args.actor,
    ts,
    version_hash,
    secret: getSecret(),
  });

  const updated = await client.query<SignoffTicket>(
    `UPDATE signoff_ticket
       SET state = 'forced_retired', reviewer = $1, signed_at = $2, signature_hmac = $3,
           comment = COALESCE($4, comment)
       WHERE id = $5
       RETURNING id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at`,
    [args.actor, ts, sig, args.comment ?? null, args.ticket_id],
  );
  const newTicket = updated.rows[0]!;

  await appendAuditEvent(client, {
    actor: args.actor,
    action: 'signoff.forced_retired',
    rule_id,
    version_hash,
    payload: {
      ticket_id: newTicket.id,
      version_id: newTicket.version_id,
      actor: args.actor,
      comment: args.comment ?? null,
    },
  });

  // 联动状态机：active→retired（信息科角色）
  let tr: { from_state: string; to_state: string; audit_event_id: number } | null = null;
  try {
    const actor: ActorContext = { actor: args.actor, role: 'info' };
    const result = await transition(client, {
      version_id: newTicket.version_id,
      to_state: 'retired',
      actor,
      reason: `force retired by info via ticket: ${newTicket.id}`,
    });
    tr = { from_state: result.from_state, to_state: result.to_state, audit_event_id: result.audit_event_id };
  } catch (e: any) {
    if (e instanceof WorkflowError && e.code === 'INVALID_TRANSITION') {
      tr = null;
    } else {
      throw e;
    }
  }

  return { ticket: newTicket, transition: tr };
}

/** 查询：按 version_id 列出全部工单（时间倒序） */
export async function listTicketsForVersion(
  client: PoolClient,
  version_id: string,
): Promise<SignoffTicket[]> {
  const r = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE version_id = $1 ORDER BY created_at DESC`,
    [version_id],
  );
  return r.rows;
}

/** 查询：按 ticket_id 读取 */
export async function getTicket(
  client: PoolClient,
  ticket_id: string,
): Promise<SignoffTicket | null> {
  const r = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE id = $1 LIMIT 1`,
    [ticket_id],
  );
  return r.rows[0] ?? null;
}

/** 列出某 state 的全部工单（供后台审批仪表盘） */
export async function listTicketsByState(
  client: PoolClient,
  state: SignoffState,
): Promise<SignoffTicket[]> {
  const r = await client.query<SignoffTicket>(
    `SELECT id, version_id, requester, reviewer, state, comment, signed_at, signature_hmac, created_at, updated_at
       FROM signoff_ticket WHERE state = $1 ORDER BY created_at DESC`,
    [state],
  );
  return r.rows;
}
