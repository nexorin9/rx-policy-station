/**
 * rx-policy-station · workflow/state-machine
 *
 * 规则版本（rule_version）的状态机：draft → testing → active → retired
 *   - 任意非 draft 状态可由 author 回退到 draft
 *   - active → retired 可由 info（信息科）强制下线（force retire）
 *
 * 设计要点：
 *   - rule_version 主体（body / version_hash / parent_hashes / content_address）严格 immutable
 *   - 仅 state / reviewer / signed_at 列允许 UPDATE（migration 003）
 *   - 每次状态转换同步追加 audit_event 'state.transition' / 'rule.version.{testing,active,retired}'
 *   - 状态转换全部走 tx()，保证「state 改 + audit 链」原子提交
 *
 * 守卫（guards）：
 *   - draft → testing：必须 typecheck 通过
 *   - testing → active：必须 signoff_ticket 已 approved
 *   - active → retired：必须 actor.role === 'info'（强制下线）
 *   - 任意 → draft：必须 actor === version.author（author 回退）
 */

import type { PoolClient } from 'pg';
import { appendAuditEvent, AuditAction } from '../storage/audit';
import { WorkflowError } from './errors';
import { findGuard } from './transitions';

export type RuleState = 'draft' | 'testing' | 'active' | 'retired';

export interface RuleVersion {
  id: string;
  rule_id: string;
  version_hash: string;
  body: Record<string, unknown>;
  state: RuleState;
  author: string;
  reviewer: string | null;
  message: string | null;
  created_at: string;
  signed_at: string | null;
}

export interface ActorContext {
  /** 工号 / 角色（'clinician' | 'signoff' | 'info' | 'audit' | 工号） */
  actor: string;
  /** 角色分类（用于守卫判断；与 actor 冗余，便于扩展） */
  role: 'clinician' | 'signoff' | 'info' | 'audit' | 'author';
}

export interface TransitionResult {
  rule_id: string;
  version_id: string;
  version_hash: string;
  from_state: RuleState;
  to_state: RuleState;
  actor: string;
  audit_event_id: number;
}

/** 合法转换矩阵（from → set of allowed tos） */
const ALLOWED: Record<RuleState, ReadonlyArray<RuleState>> = {
  draft: ['testing'],
  testing: ['active', 'draft'],
  active: ['retired', 'draft'],
  retired: ['draft'],
};

export function canTransition(from: RuleState, to: RuleState): boolean {
  return ALLOWED[from]?.includes(to) ?? false;
}

/** 读取某 version_id 的当前状态（含必要字段） */
export async function getVersionById(
  client: PoolClient,
  version_id: string,
): Promise<RuleVersion | null> {
  const r = await client.query<RuleVersion>(
    `SELECT id, rule_id, version_hash, body, state, author, reviewer, message, created_at, signed_at
       FROM rule_version WHERE id = $1 LIMIT 1`,
    [version_id],
  );
  return r.rows[0] ?? null;
}

/** 内部辅助：行级锁读出版本，防止并发转换竞态 */
async function getVersionByIdForUpdate(
  client: PoolClient,
  version_id: string,
): Promise<RuleVersion | null> {
  // 仅当 client 支持「带行锁的 SELECT」（真实 pg PoolClient）；PGlite 不支持 FOR UPDATE，跳过
  const poolAny: any = (client as any);
  const supportsForUpdate = typeof client.query === 'function' && (
    // pg 真实库可通过 client.constructor.name === 'PoolClient' 判别
    poolAny.constructor?.name === 'PoolClient'
  );
  const sql = supportsForUpdate
    ? `SELECT id, rule_id, version_hash, body, state, author, reviewer, message, created_at, signed_at
         FROM rule_version WHERE id = $1 LIMIT 1 FOR UPDATE`
    : `SELECT id, rule_id, version_hash, body, state, author, reviewer, message, created_at, signed_at
         FROM rule_version WHERE id = $1 LIMIT 1`;
  const r = await client.query<RuleVersion>(sql, [version_id]);
  return r.rows[0] ?? null;
}

/** 取与目标状态对应的 audit action */
function stateTransitionAction(to: RuleState): AuditAction {
  switch (to) {
    case 'testing':
      return 'rule.version.testing';
    case 'active':
      return 'rule.version.active';
    case 'retired':
      return 'rule.version.retired';
    case 'draft':
      return 'rule.version.created'; // draft 回退视为「再次进入工作流」
  }
}

/**
 * 状态机主函数：在事务内改写 state 列 + 同步追加 audit_event
 *
 * 调用方负责事务封装（tx() in routes），保持审计与状态原子。
 */
export async function transition(
  client: PoolClient,
  args: {
    version_id: string;
    to_state: RuleState;
    actor: ActorContext;
    reason?: string;
  },
): Promise<TransitionResult> {
  // 行锁读出版本（防并发竞态）；PGlite 不支持 FOR UPDATE 时退化到普通 SELECT
  const version = await getVersionByIdForUpdate(client, args.version_id);
  if (!version) {
    throw new WorkflowError({
      code: 'VERSION_NOT_FOUND',
      message: `rule_version not found: ${args.version_id}`,
    });
  }
  const from = version.state;
  const to = args.to_state;

  // 1. 矩阵合法性
  if (!canTransition(from, to)) {
    throw new WorkflowError({
      code: 'INVALID_TRANSITION',
      message: `transition not allowed: ${from} → ${to}`,
      from_state: from,
      to_state: to,
    });
  }

  // 2. 守卫（按 (from, to) 查表分派；具体实现见 transitions.ts）
  const guard = findGuard(from, to);
  if (guard) {
    await guard(client, version, args.actor);
  }

  // 3. 写 state（白名单列；migration 003 已允许 UPDATE state）
  // testing/active/retired 才写；draft 同状态视为 noop 不写，但仍需审计
  if (from !== to) {
    // 若 to_state === 'active'，同时写 reviewer（来自 actor.actor，承担 signoff 工单的 review 工作）
    // 这里仅作为「最近一次状态机入口的 actor」占位；具体 signoff 工单 reviewer 由 signoff 工单表存
    await client.query(
      `UPDATE rule_version SET state = $1 WHERE id = $2`,
      [to, args.version_id],
    );
    // 另起一条 UPDATE 同步 reviewer（如果 state 转换绑定了 reviewer 信息）
    if (to === 'active' || to === 'retired') {
      await client.query(
        `UPDATE rule_version SET reviewer = $1 WHERE id = $2 AND reviewer IS NULL`,
        [args.actor.actor, args.version_id],
      );
    }
  }

  // 4. 审计
  const audit = await appendAuditEvent(client, {
    actor: args.actor.actor,
    action: stateTransitionAction(to),
    rule_id: version.rule_id,
    version_hash: version.version_hash,
    payload: {
      from_state: from,
      to_state: to,
      reason: args.reason ?? null,
      actor_role: args.actor.role,
    },
  });

  // 5. 显式写一条 state.transition（统一追溯）
  if (from !== to) {
    await appendAuditEvent(client, {
      actor: args.actor.actor,
      action: 'state.transition',
      rule_id: version.rule_id,
      version_hash: version.version_hash,
      payload: {
        from_state: from,
        to_state: to,
        reason: args.reason ?? null,
        actor_role: args.actor.role,
        transition_audit_id: audit.id,
      },
    });
  }

  return {
    rule_id: version.rule_id,
    version_id: version.id,
    version_hash: version.version_hash,
    from_state: from,
    to_state: to,
    actor: args.actor.actor,
    audit_event_id: audit.id,
  };
}

/** 同状态转换的幂等返回（不写 audit / 不改 state，便于上层语义统一） */
export async function noopSameState(
  client: PoolClient,
  args: { version_id: string; actor: ActorContext },
): Promise<TransitionResult> {
  const version = await getVersionById(client, args.version_id);
  if (!version) {
    throw new WorkflowError({
      code: 'VERSION_NOT_FOUND',
      message: `rule_version not found: ${args.version_id}`,
    });
  }
  return {
    rule_id: version.rule_id,
    version_id: version.id,
    version_hash: version.version_hash,
    from_state: version.state,
    to_state: version.state,
    actor: args.actor.actor,
    audit_event_id: 0,
  };
}
