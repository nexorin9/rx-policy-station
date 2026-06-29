/**
 * rx-policy-station · backend/modules/versioning/rollback
 * 一键回滚：基于某历史 version_hash 创建一个**新** version_hash，
 * 内容与历史版本一致，parent = 当前 active（保留历史链），state='active'。
 *
 * 设计要点：
 *   - rule_version 不可变（DB 触发器）—— 所以「回滚」本质上是「创建一份新版本，
 *     内容复制自目标历史版本」，并更新 rule_active_pointer 指向新版本。
 *   - 旧 active 在 rule_version.state 上保持 'active'（immutable），但
 *     rule_active_pointer 不再指向它 —— 它不再是「运行态 active」。
 *   - 同步追加 audit_event 'rule.version.rolled_back'，payload 含 source_hash。
 */
import type { PoolClient } from 'pg';
import { contentAddress } from '@rxps/shared';
import { createVersion, getVersion, getActiveVersion } from '../storage/versioning';
import { appendAuditEvent } from '../storage/audit';

export interface RollbackResult {
  /** 新建 version 的 hash（state=active） */
  new_version_hash: string;
  /** 被回滚到的历史 version hash */
  target_hash: string;
  /** 新建 version 的父（=旧运行态 active，没有则 []） */
  parent_hashes: string[];
  content_address: string;
  audit_event_id: number;
  /** 之前运行态 active 的 hash（可能为 null：原本无 active） */
  prev_active_hash: string | null;
}

/** 把 rule_active_pointer 写入 / 更新为某 version_hash */
async function setActivePointer(
  client: PoolClient,
  args: { rule_id: string; version_hash: string; set_by: string; prev_version_hash: string | null },
): Promise<void> {
  await client.query(
    `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (rule_id)
     DO UPDATE SET version_hash = EXCLUDED.version_hash,
                   prev_version_hash = EXCLUDED.prev_version_hash,
                   set_by = EXCLUDED.set_by,
                   set_at = NOW()`,
    [args.rule_id, args.version_hash, args.set_by, args.prev_version_hash],
  );
}

/** 读取运行态 active（通过 rule_active_pointer；缺省回退到 state='active' 最新一条） */
export async function getOperationalActive(
  client: PoolClient,
  rule_id: string,
): Promise<{ version_hash: string; source: 'pointer' | 'state' } | null> {
  const pointer = await client.query<{ version_hash: string }>(
    `SELECT version_hash FROM rule_active_pointer WHERE rule_id = $1 LIMIT 1`,
    [rule_id],
  );
  if (pointer.rows.length > 0) {
    return { version_hash: pointer.rows[0]!.version_hash, source: 'pointer' };
  }
  // 回退：state='active' 最新一条（兼容 task 4 写过的版本）
  const fallback = await client.query<{ version_hash: string }>(
    `SELECT version_hash FROM rule_version
       WHERE rule_id = $1 AND state = 'active'
       ORDER BY created_at DESC LIMIT 1`,
    [rule_id],
  );
  if (fallback.rows.length === 0) return null;
  return { version_hash: fallback.rows[0]!.version_hash, source: 'state' };
}

/** 一键回滚：创建新 version + 更新 active pointer + 写 audit */
export async function rollbackTo(
  client: PoolClient,
  args: {
    rule_id: string;
    target_hash: string;
    actor: string;
    message?: string;
  },
): Promise<RollbackResult> {
  // 1) 校验 target 存在
  const target = await getVersion(client, args.target_hash);
  if (!target) {
    throw new Error(`target version not found: ${args.target_hash}`);
  }
  if (target.rule_id !== args.rule_id) {
    throw new Error(
      `target version ${args.target_hash} belongs to rule_id=${target.rule_id}, not ${args.rule_id}`,
    );
  }

  // 2) 找当前运行态 active（作为新版本的 parent）
  const currentActive = await getActiveVersion(client, args.rule_id);
  const prevActiveHash = currentActive?.version_hash ?? null;

  // 3) 如果 target 就是当前 active：no-op，返回 200 OK + 提示（仍写 audit）
  if (prevActiveHash === args.target_hash) {
    const audit = await appendAuditEvent(client, {
      actor: args.actor,
      action: 'rule.version.rolled_back',
      rule_id: args.rule_id,
      version_hash: args.target_hash,
      payload: {
        target_hash: args.target_hash,
        prev_active_hash: prevActiveHash,
        content_address: contentAddress(target.body),
        no_op: true,
        message: args.message ?? null,
      },
    });
    return {
      new_version_hash: args.target_hash,
      target_hash: args.target_hash,
      parent_hashes: [],
      content_address: contentAddress(target.body),
      audit_event_id: audit.id,
      prev_active_hash: prevActiveHash,
    };
  }

  // 4) 创建新 version（body 复制 target，parent=当前 active）
  const created = await createVersion(client, {
    rule_id: args.rule_id,
    body: target.body as Record<string, unknown>,
    parent_hashes: prevActiveHash ? [prevActiveHash] : [],
    author: args.actor,
    reviewer: null,
    message: args.message ?? `rollback to ${args.target_hash.slice(0, 8)}`,
    state: 'active',
    skip_audit: true, // 自己写一条更明确的 rolled_back 审计，跳过默认的 rule.version.created
  });

  // 5) 更新 active pointer
  await setActivePointer(client, {
    rule_id: args.rule_id,
    version_hash: created.version_hash,
    set_by: args.actor,
    prev_version_hash: prevActiveHash,
  });

  // 6) 写 rolled_back 审计
  const audit = await appendAuditEvent(client, {
    actor: args.actor,
    action: 'rule.version.rolled_back',
    rule_id: args.rule_id,
    version_hash: created.version_hash,
    payload: {
      target_hash: args.target_hash,
      prev_active_hash: prevActiveHash,
      content_address: created.content_address,
      message: args.message ?? null,
    },
  });

  return {
    new_version_hash: created.version_hash,
    target_hash: args.target_hash,
    parent_hashes: created.parent_hashes,
    content_address: created.content_address,
    audit_event_id: audit.id,
    prev_active_hash: prevActiveHash,
  };
}
