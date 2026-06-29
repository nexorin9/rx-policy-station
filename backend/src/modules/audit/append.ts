/**
 * rx-policy-station · backend/modules/audit/append
 *
 * 审计事件 append-only 写入（任务 38）：
 *  - re-export storage/audit.appendAuditEvent，便于 audit 模块对外统一入口
 *  - 配套 appendAuditChain(...) 包装：在事务内追加 N 条事件，保证「业务 + 审计」原子提交
 *  - 提供 type-safe 的强类型 action（基于 audit/types.ts）
 *
 * 关键约束（与 storage/audit.appendAuditEvent 一致）：
 *  - payload 必须可序列化为 JSON（无 Buffer / Function / undefined）
 *  - signature = HMAC-SHA256(payload_sha256, AUDIT_HMAC_SECRET)
 *  - prev_hash 自动取上一条事件的 payload_sha256
 *  - 调用方负责事务封装（保持「业务动作 + 审计」原子提交）
 */
import type { PoolClient } from 'pg';
import {
  appendAuditEvent as _appendAuditEvent,
  type AppendAuditEventInput,
  type AppendAuditEventResult,
  type VerifyChainResult,
  verifyChain as _verifyChain,
} from '../storage/audit';
import { isKnownAuditAction, type AuditAction } from './types';

/** 重新导出，便于 audit 模块对外暴露 */
export const appendAuditEvent = _appendAuditEvent;
export type { AppendAuditEventInput, AppendAuditEventResult };
export { _verifyChain as verifyChain, type VerifyChainResult };

/** 类型强化版：要求 action 必须是已知 AuditAction；
 *  未知 action 通过 `appendAuditEventRaw` 路径（避免类型层误用） */
export interface TypedAppendInput {
  actor: string;
  action: AuditAction;
  rule_id?: string | null;
  version_hash?: string | null;
  payload: Record<string, unknown>;
  /** 自定义签名 secret（测试时可注入） */
  secret?: string;
}

/** 强类型追加（已知 action）；未知 action 由 TypeScript 编译期拦截 */
export async function appendTypedAuditEvent(
  client: PoolClient,
  input: TypedAppendInput,
): Promise<AppendAuditEventResult> {
  if (!isKnownAuditAction(input.action)) {
    throw new Error(`unknown audit action: ${input.action}`);
  }
  return _appendAuditEvent(client, input);
}

/** 在同一事务内追加多条审计事件（用于「状态机一次转换写 N 条审计」场景） */
export async function appendAuditChain(
  client: PoolClient,
  events: ReadonlyArray<AppendAuditEventInput>,
): Promise<AppendAuditEventResult[]> {
  const out: AppendAuditEventResult[] = [];
  for (const e of events) {
    out.push(await _appendAuditEvent(client, e));
  }
  return out;
}
