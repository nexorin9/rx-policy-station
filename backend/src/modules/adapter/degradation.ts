/**
 * rx-policy-station · backend/modules/adapter · degradation
 *
 * 适配器断连降级（任务 29）：
 *   - 断连检测：复用 status.ts 的 deriveStatus，给出 online / degraded / offline 列表
 *   - 上线阻断：当所有 enabled 适配器均处于 offline（或注册表为空）时，
 *     阻止 testing→active 转换（由 transitions.ts testingToActiveGuard 调用）
 *   - 未下发告警：active 规则集中「未被任一 online 适配器 last_pulled_version 命中」
 *     的规则数；≥1 条即向配置台触发红色 banner
 *
 * 设计要点：
 *   - 与 status.ts 解耦：本模块专注「编排决策」（阻断 + 告警），
 *     状态聚合由 status.ts 提供
 *   - 不发 HTTP：纯逻辑函数，便于单元测试与路由层复用
 *   - 给未下发告警提供稳定的结构 {unpushed_hashes[], unpushed_count, online_adapters[]}
 *     供 /adapters 面板 + /signoff 页 PreflightHints 共用
 */

import type { PoolClient } from 'pg';
import { countUnpushedRules, deriveStatus } from './status';
import type { AdapterRow, AdapterStatus } from './types';
import { WorkflowError } from '../workflow/errors';

/** 未下发告警结构（供前端 /adapters 页面 + /signoff 预审共用） */
export interface UnpushedAlert {
  /** 当前所有 active 规则 hash（来自 rule_active_pointer） */
  active_hashes: string[];
  /** 在线适配器列表（运行态 status=online，且 enabled） */
  online_adapters: AdapterRow[];
  /** 命中任一在线适配器 last_pulled_version 的 hash 集合 */
  pulled_hashes: string[];
  /** 未被任一在线适配器拉取的 active 规则 hash 列表 */
  unpushed_hashes: string[];
  /** 未下发规则数（=unpushed_hashes.length） */
  unpushed_count: number;
  /** 是否需要向配置台显示红色 banner */
  has_unpushed: boolean;
  generated_at: string;
}

/** 获取某列表中所有运行态 status=online 的适配器（衍生） */
export function onlineAdapters(
  rows: AdapterRow[],
  now: Date = new Date(),
): AdapterRow[] {
  return rows.filter((r) => deriveStatus(r, now) === 'online');
}

/** 获取某列表中所有运行态 status=offline 的适配器（衍生） */
export function offlineAdapters(
  rows: AdapterRow[],
  now: Date = new Date(),
): AdapterRow[] {
  return rows.filter((r) => deriveStatus(r, now) === 'offline');
}

/** 简单断连检测：是否有至少一个 enabled 且当前 online 的适配器 */
export function hasAnyOnlineAdapter(
  rows: AdapterRow[],
  now: Date = new Date(),
): boolean {
  return onlineAdapters(rows, now).length > 0;
}

/**
 * 列出所有 active 规则的 version_hash（含完整字段，供联调用）
 */
async function listActiveRuleHashesDetailed(
  client: PoolClient,
): Promise<string[]> {
  const r = await client.query<{ version_hash: string }>(
    `SELECT version_hash FROM rule_active_pointer`,
  );
  return r.rows.map((x) => x.version_hash);
}

/**
 * 构造未下发告警对象。
 * 来源：当前 active 规则集（rule_active_pointer）+ 所有 enabled 适配器列表
 * 输出：unpushed_hashes / pulled_hashes / has_unpushed，供前端 banner 渲染。
 */
export async function buildUnpushedAlert(
  client: PoolClient,
  rows: AdapterRow[],
  now: Date = new Date(),
): Promise<UnpushedAlert> {
  const onlineRows = onlineAdapters(rows, now);
  const activeHashes = await listActiveRuleHashesDetailed(client);
  const pulled = new Set<string>();
  for (const r of onlineRows) {
    if (r.last_pulled_version) pulled.add(r.last_pulled_version);
  }
  const unpushed = activeHashes.filter((h) => !pulled.has(h));
  return {
    active_hashes: activeHashes,
    online_adapters: onlineRows,
    pulled_hashes: Array.from(pulled),
    unpushed_hashes: unpushed,
    unpushed_count: unpushed.length,
    has_unpushed: unpushed.length > 0,
    generated_at: now.toISOString(),
  };
}

/**
 * 把在线适配器数量、未下发规则数、是否阻断打包为阻断决策结果。
 * 路由层 / 工作流守卫可直接用此返回值做 UI 提示或阻断。
 */
export interface PublishGateDecision {
  can_publish: boolean;
  online_count: number;
  offline_count: number;
  disabled_count: number;
  unpushed_rules: number;
  reason?: 'NO_ONLINE_ADAPTER' | 'UNPUSHED_RULES' | null;
}

/**
 * 决策 testing→active / publish / rollback 联动发布 是否放行：
 *   - must_have_online=true 时（默认），无任一 online 适配器 → can_publish=false
 *   - unpushed_rules 始终计算并返回（供前端 banner）
 */
export async function decidePublishGate(
  client: PoolClient,
  rows: AdapterRow[],
  opts: { must_have_online?: boolean; now?: Date } = {},
): Promise<PublishGateDecision> {
  const mustHaveOnline = opts.must_have_online ?? true;
  const now = opts.now ?? new Date();
  let online = 0;
  let offline = 0;
  let disabled = 0;
  for (const r of rows) {
    const s = deriveStatus(r, now);
    if (s === 'online') online += 1;
    else if (s === 'offline') offline += 1;
    else if (s === 'disabled') disabled += 1;
    // degraded 计入「在线」候选（任务 26 定义：5min 内 online，5-30min degraded）
    // 这里为放行决策只允许严格 online，避免 30min stale 仍通过
  }
  const unpushed = await countUnpushedRules(client, rows, now);
  let reason: PublishGateDecision['reason'] = null;
  if (mustHaveOnline && online === 0) {
    reason = rows.length === 0 ? 'NO_ONLINE_ADAPTER' : 'NO_ONLINE_ADAPTER';
  } else if (unpushed > 0) {
    // 仅作为信息提示；must_have_online=true 时不会因未下发阻断
    reason = null;
  }
  return {
    can_publish: reason === null,
    online_count: online,
    offline_count: offline,
    disabled_count: disabled,
    unpushed_rules: unpushed,
    reason,
  };
}

/**
 * 测试 / 守卫用短路断言：调用方传入已计算好的 gate 决策，直接抛错。
 * routes 不直接调用本函数（避免重复 IO）；transitions.ts 自行调用
 * countOnlineAdapters() 然后选择是否调用此断言。
 */
export function assertPublishGateAllows(
  decision: PublishGateDecision,
  fallback_unpushed?: number,
): void {
  if (!decision.can_publish) {
    throw new WorkflowError({
      code: 'ADAPTER_OFFLINE_BLOCKS_PUBLISH',
      message:
        'testing→active is blocked: no online adapter can receive the rule version. ' +
        'Check adapter heartbeats and registrations before publishing.',
      details: {
        online_count: decision.online_count,
        offline_count: decision.offline_count,
        disabled_count: decision.disabled_count,
        unpushed_rules: decision.unpushed_rules ?? fallback_unpushed ?? 0,
      },
    });
  }
}

/**
 * 实时检测 + 断言（行内 helper）：从 client 取所有 enabled 适配器，
 * 计算 online 数；若必须在线且为 0 则抛 WorkflowError。
 * transitions.ts testingToActiveGuard 会调用此函数。
 */
export async function assertActiveAdaptersOnline(
  client: PoolClient,
  ctx: { must_have_online?: boolean; now?: Date } = {},
): Promise<PublishGateDecision> {
  const r = await client.query<AdapterRow>(
    `SELECT id, vendor, protocol, endpoint, credentials_ref,
            last_heartbeat, last_pulled_version, status, enabled,
            created_at, updated_at
       FROM adapter_registration
      WHERE enabled = TRUE`,
  );
  const rows = r.rows;
  const decision = await decidePublishGate(client, rows, {
    must_have_online: ctx.must_have_online ?? true,
    now: ctx.now,
  });
  if (!decision.can_publish) {
    assertPublishGateAllows(decision);
  }
  return decision;
}

/** 衍生 status 计数（用于聚合导出 / 调试） */
export interface StatusCounts {
  online: number;
  degraded: number;
  offline: number;
  disabled: number;
}

export function statusCounts(rows: AdapterRow[], now: Date = new Date()): StatusCounts {
  const out: StatusCounts = { online: 0, degraded: 0, offline: 0, disabled: 0 };
  for (const r of rows) {
    const s = deriveStatus(r, now) as AdapterStatus;
    out[s] += 1;
  }
  return out;
}
