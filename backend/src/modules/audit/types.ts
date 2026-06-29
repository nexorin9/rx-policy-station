/**
 * rx-policy-station · backend/modules/audit/types
 *
 * 审计事件 action 枚举（任务 38）：
 *  - 集中维护「业务事件 → 审计 action」映射
 *  - 配套 helper 用于在 workflow / versioning / adapter 各模块统一引用
 *  - 与 storage/audit.ts 的 AuditAction union 保持一致
 *
 * 设计要点：
 *  - 业务层用 enum-like union（type + const 双重）做穷尽匹配
 *  - 业务事件命名规范：{domain}.{action}，domain ∈ rule.version / signoff / state / adapter / prescription / audit
 *  - 允许通过 AuditActionLike 接受 string（向后兼容 storage/audit 的 string 兜底）
 */
import type { AuditAction as StorageAuditAction } from '../storage/audit';

/** 业务事件常量（字符串字面量 union） */
export const AUDIT_ACTIONS = {
  // ---- rule_version 生命周期 ----
  RULE_VERSION_CREATED: 'rule.version.created',
  RULE_VERSION_TESTING: 'rule.version.testing',
  RULE_VERSION_ACTIVE: 'rule.version.active',
  RULE_VERSION_RETIRED: 'rule.version.retired',
  RULE_VERSION_ROLLED_BACK: 'rule.version.rolled_back',
  RULE_MERGED: 'rule.merged',
  // ---- 状态机 ----
  STATE_TRANSITION: 'state.transition',
  // ---- signoff 工单 ----
  SIGNOFF_CREATED: 'signoff.created',
  SIGNOFF_APPROVED: 'signoff.approved',
  SIGNOFF_REJECTED: 'signoff.rejected',
  SIGNOFF_FORCED_RETIRED: 'signoff.forced_retired',
  // ---- 适配器 ----
  ADAPTER_REGISTERED: 'adapter.registered',
  ADAPTER_HEARTBEAT: 'adapter.heartbeat',
  ADAPTER_PUSHED: 'adapter.pushed',
  ADAPTER_OFFLINE: 'adapter.offline',
  // ---- 处方评估 ----
  PRESCRIPTION_EVAL: 'prescription.eval',
  // ---- 审计自身 ----
  AUDIT_EXPORTED: 'audit.exported',
} as const;

/** AuditAction 类型（基于 const union 推导；与 storage/audit 兼容） */
export type AuditAction =
  | typeof AUDIT_ACTIONS[keyof typeof AUDIT_ACTIONS]
  | StorageAuditAction;

/** 检查某 action 是否是受支持的（业务 + storage 都接受） */
export function isKnownAuditAction(action: string): action is AuditAction {
  const known = new Set<string>(Object.values(AUDIT_ACTIONS));
  return known.has(action);
}

/** 把任意字符串归一为 AuditAction（未识别则原样返回；类型层视为 string） */
export function normalizeAuditAction(action: string): AuditAction {
  return action as AuditAction;
}

/** 按 domain 桶计数（供 verifyChainFiltered 报告） */
export function domainOf(action: AuditAction | string): string {
  const i = action.indexOf('.');
  return i > 0 ? action.slice(0, i) : 'unknown';
}
