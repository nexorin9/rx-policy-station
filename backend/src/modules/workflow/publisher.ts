/**
 * rx-policy-station · workflow/publisher
 *
 * 规则版本发布通道：
 *   - rule_version state 由 testing 转 active 后，异步推送到所有 enabled 适配器
 *   - 适配器热加载缓存：mock-adapter 启动时拉取 + 30s 轮询（由 adapter/poller.ts 提供）
 *   - 发布失败时回滚 state 至 testing 并追加 audit_event
 *   - 适配器断连（无 online）时阻断 testing→active 转换（在 transitions.ts 守卫中实现）
 *   - rollback 联动：旧 active 自动 retired、新版本 state=active（由 versioning/rollback.ts 负责）
 *
 * 推送模式（push）：
 *   - publishVersion(version_id) → 对每个 enabled adapter 调一次 /push 端点
 *   - mock-adapter 暴露 POST /push（4011 + 4012），接收 {version_hash, body, ...}
 *   - 失败定义：HTTP 非 2xx / 5s 超时 / 网络错误
 *
 * 与 adapter/cache.ts 配合：
 *   - adapter 端仍按 30s 轮询拉取 /v1/rules/active（pull 兜底）
 *   - push 模式是「主动告知」，可让 mock-adapter 立即失效缓存（无需等 30s）
 */

import type { PoolClient } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { appendAuditEvent } from '../storage/audit';
import { WorkflowError } from './errors';
import { listEnabledAdapters, deriveStatus, type AdapterRow } from '../adapter';
import { getVersionById, type ActorContext, type RuleVersion } from './state-machine';

/** 单次推送结果（对单个 adapter） */
export interface PushTargetResult {
  adapter_id: string;
  vendor: string;
  endpoint: string;
  ok: boolean;
  http_status: number | null;
  error: string | null;
  elapsed_ms: number;
}

/** 整体 publish 调用结果 */
export interface PublishResult {
  version_id: string;
  version_hash: string;
  rule_id: string;
  state: 'active' | 'testing';
  /** 至少一个 online 适配器成功接收 */
  ok: boolean;
  /** 推送目标列表 */
  targets: PushTargetResult[];
  /** 推送成功 / 失败的适配器数量 */
  summary: { total: number; ok: number; failed: number; offline: number };
  /** 失败时的 audit_event_id（rollback 落盘） */
  audit_event_id: number;
  /** 如果失败已触发 rollback：rollback 后 version 的 state */
  rolled_back_to?: 'testing';
  elapsed_ms: number;
}

/** 推送到单个 adapter 的入参（HTTP body） */
export interface PushPayload {
  event: 'rule.published';
  version_id: string;
  version_hash: string;
  rule_id: string;
  body: Record<string, unknown>;
  target_codes: string[];
  target_departments: string[];
  severity: string;
  category: string;
  ts: string;
  actor: string;
}

/** push 单个 adapter 时的可注入 HTTP 客户端（默认用全局 fetch） */
export type HttpPushFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

const DEFAULT_HTTP_PUSH: HttpPushFn = async (url, init) => {
  const r = await fetch(url, init as unknown as RequestInit);
  return { status: r.status, text: () => r.text() };
};

/** 单个 push 调用的超时（毫秒） */
const PUSH_TIMEOUT_MS = Number(process.env.PUBLISH_TIMEOUT_MS ?? 5000);

/** 推送一个 version 到一个 adapter */
async function pushToAdapter(
  adapter: AdapterRow,
  payload: PushPayload,
  options: { http?: HttpPushFn } = {},
): Promise<PushTargetResult> {
  const started = Date.now();
  const http = options.http ?? DEFAULT_HTTP_PUSH;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
  try {
    const url = `${adapter.endpoint.replace(/\/+$/, '')}/push`;
    const resp = await http(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-rxps-push': '1' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return {
      adapter_id: adapter.id,
      vendor: adapter.vendor,
      endpoint: adapter.endpoint,
      ok: resp.status >= 200 && resp.status < 300,
      http_status: resp.status,
      error: resp.status >= 200 && resp.status < 300 ? null : `HTTP ${resp.status}`,
      elapsed_ms: Date.now() - started,
    };
  } catch (e: any) {
    return {
      adapter_id: adapter.id,
      vendor: adapter.vendor,
      endpoint: adapter.endpoint,
      ok: false,
      http_status: null,
      error: e?.message ?? String(e),
      elapsed_ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 检查是否至少有 1 个 online adapter（用于状态机阻断守卫） */
export async function hasOnlineAdapter(client: PoolClient): Promise<boolean> {
  const rows = await listEnabledAdapters(client);
  return rows.some((r) => deriveStatus(r) === 'online');
}

/** 加载 target_codes / target_departments（rule_definition 表 JSONB） */
async function loadRuleDefinitionFields(
  client: PoolClient,
  rule_id: string,
): Promise<{ target_codes: string[]; target_departments: string[]; severity: string; category: string }> {
  const r = await client.query<{
    target_codes: string[];
    target_departments: string[];
    severity: string;
    category: string;
  }>(
    `SELECT target_codes, target_departments, severity, category
       FROM rule_definition WHERE id = $1 LIMIT 1`,
    [rule_id],
  );
  if (r.rows.length === 0) {
    return { target_codes: [], target_departments: [], severity: 'info', category: 'unknown' };
  }
  const row = r.rows[0]!;
  return {
    target_codes: row.target_codes ?? [],
    target_departments: row.target_departments ?? [],
    severity: row.severity,
    category: row.category,
  };
}

/**
 * 发布一个 version 到所有 enabled 适配器。
 *
 * 设计取舍：
 *   - 整体事务外推送（push 失败不污染 DB 事务）
 *   - 全部成功 → 写一条 'adapter.pushed' 审计
 *   - 全部失败 → 回滚 state 至 testing（额外写一条 'rule.version.testing' + 'state.transition'）
 *   - 部分成功 → 不回滚（至少有一个 online 适配器已收到），但返回 ok=false 让前端提示
 *
 * 注意：本函数不主动触发 state 转换。状态机由 routes/workflow.ts /v1/workflow/submit
 * 走 transition() 完成，本函数在状态已经是 active 之后（或被外部显式调用）执行推送。
 * 若需「先 publish 再 transition」，可由调用方在 transition 之后调本函数。
 */
export async function publishVersion(
  client: PoolClient,
  args: {
    version_id: string;
    actor: ActorContext;
    /**
     * 推送到适配器之后是否允许 state 转换（默认 false：仅推送已 active 的版本）
     *  - 设为 true：调用方期望本函数负责将 state 切到 active（要求当前是 testing）
     */
    allow_state_transition?: boolean;
    http?: HttpPushFn;
  },
): Promise<PublishResult> {
  const started = Date.now();

  // 1) 加载 version
  const version = await getVersionById(client, args.version_id);
  if (!version) {
    throw new WorkflowError({
      code: 'VERSION_NOT_FOUND',
      message: `rule_version not found: ${args.version_id}`,
    });
  }

  // 2) 若允许 state 转换：testing → active（先转换再推送；signoff 守卫由 transitions.ts 保证）
  let transitioned = false;
  if (args.allow_state_transition) {
    if (version.state !== 'testing') {
      throw new WorkflowError({
        code: 'INVALID_STATE',
        message: `publishVersion(state_transition=true) requires state=testing, got '${version.state}'`,
        from_state: version.state,
        to_state: 'active',
      });
    }
    // 注意：此处不重新调 transition()（会再写 state 触发守卫 + 审计），
    // 由调用方负责 signoff 守卫；本函数仅做推送 + 状态回滚
    // 若 state 已经是 active（幂等场景），跳过
    transitioned = (version.state as string) === 'active';
  } else {
    // 默认路径：version 必须是 active / testing 之一
    if (version.state !== 'active' && version.state !== 'testing') {
      throw new WorkflowError({
        code: 'INVALID_STATE',
        message: `publishVersion requires state in (active, testing), got '${version.state}'`,
        from_state: version.state,
      });
    }
  }

  // 3) 加载 rule_definition 字段
  const def = await loadRuleDefinitionFields(client, version.rule_id);

  // 4) 加载 enabled 适配器列表
  const adapters = await listEnabledAdapters(client);

  // 5) 构造 payload 并并发推送
  const payload: PushPayload = {
    event: 'rule.published',
    version_id: version.id,
    version_hash: version.version_hash,
    rule_id: version.rule_id,
    body: version.body,
    target_codes: def.target_codes,
    target_departments: def.target_departments,
    severity: def.severity,
    category: def.category,
    ts: new Date().toISOString(),
    actor: args.actor.actor,
  };

  const targets: PushTargetResult[] = [];
  let okCount = 0;
  let failCount = 0;
  let offlineCount = 0;

  // 串行推送（避免瞬时打爆下游 mock-adapter；并发可加 PUSH_CONCURRENCY env 控制）
  for (const adapter of adapters) {
    const derived = deriveStatus(adapter);
    if (derived === 'offline' || derived === 'disabled') {
      // 跳过真正 offline / disabled 的适配器（不再浪费超时）
      offlineCount += 1;
      targets.push({
        adapter_id: adapter.id,
        vendor: adapter.vendor,
        endpoint: adapter.endpoint,
        ok: false,
        http_status: null,
        error: `adapter_status=${derived} (skipped)`,
        elapsed_ms: 0,
      });
      continue;
    }
    const r = await pushToAdapter(adapter, payload, { http: args.http });
    targets.push(r);
    if (r.ok) okCount += 1;
    else failCount += 1;
  }

  const allFailed = (adapters.length === 0) || (adapters.length > 0 && okCount === 0);
  const summary = { total: adapters.length, ok: okCount, failed: failCount, offline: offlineCount };

  // 6) 写审计
  const audit = await appendAuditEvent(client, {
    actor: args.actor.actor,
    action: 'adapter.pushed',
    rule_id: version.rule_id,
    version_hash: version.version_hash,
    payload: {
      version_id: version.id,
      total: summary.total,
      ok: summary.ok,
      failed: summary.failed,
      offline: summary.offline,
      targets: targets.map((t) => ({
        adapter_id: t.adapter_id,
        ok: t.ok,
        http_status: t.http_status,
        error: t.error,
        elapsed_ms: t.elapsed_ms,
      })),
    },
  });

  // 7) 全部失败 → 回滚 state 至 testing（如当前是 active）并写 audit
  let rolled_back_to: 'testing' | undefined;
  if (allFailed && version.state === 'active') {
    await client.query(`UPDATE rule_version SET state = 'testing' WHERE id = $1`, [version.id]);
    rolled_back_to = 'testing';
    await appendAuditEvent(client, {
      actor: args.actor.actor,
      action: 'rule.version.testing',
      rule_id: version.rule_id,
      version_hash: version.version_hash,
      payload: {
        reason: 'publish_to_adapters_failed_rollback',
        from_state: 'active',
        to_state: 'testing',
        audit_event_id: audit.id,
        summary,
      },
    });
  }

  return {
    version_id: version.id,
    version_hash: version.version_hash,
    rule_id: version.rule_id,
    state: rolled_back_to ? ('testing' as const) : (version.state as 'active' | 'testing'),
    ok: okCount > 0,
    targets,
    summary,
    audit_event_id: audit.id,
    rolled_back_to,
    elapsed_ms: Date.now() - started,
  };
}

/** 等待若干毫秒（导出便于测试用，生产端使用 process.nextTick / setTimeout） */
export const sleep = (ms: number) => delay(ms);

/**
 * rollback-activate 联动：
 *   - 一键回滚到历史 version（调用 versioning/rollback.ts） → 旧 active 自然 retired
 *   - 调 publishVersion 推送到所有 enabled 适配器
 *   - 与 state machine 无关：rollback.ts 自身已写 rule.version.rolled_back 审计
 *
 * 简化版实现：仅组合 rollbackTo + publishVersion，逻辑由 routes 层串接
 */
export async function rollbackAndPublish(
  client: PoolClient,
  args: {
    rule_id: string;
    target_hash: string;
    actor: ActorContext;
    http?: HttpPushFn;
  },
): Promise<{ rollback: Awaited<ReturnType<typeof import('../versioning/rollback').rollbackTo>>; publish: PublishResult }> {
  // 1) rollback
  const { rollbackTo } = await import('../versioning/rollback');
  const rollback = await rollbackTo(client, {
    rule_id: args.rule_id,
    target_hash: args.target_hash,
    actor: args.actor.actor,
    message: `rollback via publish channel`,
  });

  // 2) 推送新 active（按 version_hash 找 id）
  const v = await client.query<{ id: string }>(
    `SELECT id FROM rule_version WHERE version_hash = $1 LIMIT 1`,
    [rollback.new_version_hash],
  );
  if (v.rows.length === 0) {
    throw new WorkflowError({
      code: 'VERSION_NOT_FOUND',
      message: `rolled-back version not found: ${rollback.new_version_hash}`,
    });
  }

  // 3) publish
  const publish = await publishVersion(client, {
    version_id: v.rows[0]!.id,
    actor: args.actor,
    http: args.http,
  });

  return { rollback, publish };
}

/** 重新导出 RuleVersion 类型，便于上层引用 */
export type { RuleVersion };
