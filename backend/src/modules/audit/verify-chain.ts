/**
 * rx-policy-station · backend/modules/audit/verify-chain
 *
 * 自洽验证整条 audit_event 链：
 *  - 重算 prev_hash 指针（每条事件的 prev_hash 必须等于上一条的 payload_sha256）
 *  - 重算 HMAC 签名（每条事件的 signature 必须等于 HMAC-SHA256(payload_sha256, secret)）
 *  - 任一不一致 → 返回首个不一致事件 id 与原因
 *
 * 与 storage/audit.verifyChain 区别：
 *  - storage/audit 是「无过滤」全链验证（DB 直查）
 *  - 本模块支持按 rule_id / version_hash / 时间区间过滤后再校验
 *  - 增加分桶统计（按 action 分类计数）便于审计报告
 */
import type { PoolClient } from 'pg';
import { verifyChain as _verifyChain, type VerifyChainResult as _VerifyChainResult } from '../storage/audit';
import { withClient } from '../storage/db';

export interface VerifyChainFilter {
  rule_id?: string;
  version_hash?: string;
  from_ts?: string;
  to_ts?: string;
}

export interface VerifyChainDetailedResult extends _VerifyChainResult {
  filter: VerifyChainFilter;
  /** 仅在校验范围内的事件数（subset）；verify 跑的仍然是范围内子链 */
  range_total: number;
  /** 整条 audit_event 链的总长度（无过滤） */
  total_in_db: number;
  /** 按 action 桶计数（仅在 range_total > 0 时填充） */
  action_counts: Record<string, number>;
  /** 子链首条事件 id（若 range_total > 0） */
  first_event_id?: number;
  /** 子链末条事件 id（若 range_total > 0） */
  last_event_id?: number;
}

interface AuditRow {
  id: number;
  actor: string;
  action: string;
  rule_id: string | null;
  version_hash: string | null;
  prev_hash: string | null;
  payload_sha256: string;
  signature: string;
  ts: string;
}

function buildWhere(filter: VerifyChainFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.rule_id) {
    params.push(filter.rule_id);
    clauses.push(`rule_id = $${params.length}`);
  }
  if (filter.version_hash) {
    params.push(filter.version_hash);
    clauses.push(`version_hash = $${params.length}`);
  }
  if (filter.from_ts) {
    params.push(filter.from_ts);
    clauses.push(`ts >= $${params.length}`);
  }
  if (filter.to_ts) {
    params.push(filter.to_ts);
    clauses.push(`ts <= $${params.length}`);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

/**
 * 校验过滤范围内的 audit_event 子链。
 * 重要：范围是**按规则筛选后的事件集**。我们把 prev_hash 链约束应用到该子集
 * 内部（即将子集视作一条独立链来重算），而**不是**沿用 DB 全链的 prev_hash。
 * 这样可单独验证「某条规则在某个时间窗内的所有动作」是否自洽。
 */
export async function verifyChainFiltered(
  filterOrClient: VerifyChainFilter | PoolClient = {},
  maybeFilter: VerifyChainFilter = {},
  opts: { secret?: string } = {},
): Promise<VerifyChainDetailedResult> {
  // 重载签名支持两种调用形态：
  //   verifyChainFiltered(filter) —— 路由调用（用默认 pool）
  //   verifyChainFiltered(client, filter, opts?) —— 测试直接传 client
  let client: PoolClient;
  let filter: VerifyChainFilter;
  if (filterOrClient && typeof (filterOrClient as PoolClient).query === 'function') {
    client = filterOrClient as PoolClient;
    filter = maybeFilter;
  } else {
    filter = (filterOrClient as VerifyChainFilter) ?? {};
    // 通过 withClient 兼容 PGlite / pg Pool 两种环境
    return _verifyChainFilteredImpl(filter, opts);
  }

  return _runWithClient(client, filter, opts);
}

async function _runWithClient(
  client: PoolClient,
  filter: VerifyChainFilter,
  opts: { secret?: string },
): Promise<VerifyChainDetailedResult> {
  return _doVerify(client, filter, opts);
}

async function _verifyChainFilteredImpl(
  filter: VerifyChainFilter,
  opts: { secret?: string },
): Promise<VerifyChainDetailedResult> {
  return withClient((client) => _doVerify(client, filter, opts));
}

async function _doVerify(
  client: PoolClient,
  filter: VerifyChainFilter,
  opts: { secret?: string },
): Promise<VerifyChainDetailedResult> {
  // 1) 取全链总数（用于报告 total_in_db）
  const totalRow = await client.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM audit_event`);
  const total_in_db = Number(totalRow.rows[0]?.c ?? '0');

  // 2) 取过滤范围内事件（按 id 升序）
  const { sql: whereSql, params } = buildWhere(filter);
  const rows = await client.query<AuditRow>(
    `SELECT id, actor, action, rule_id, version_hash, prev_hash, payload_sha256, signature, ts
       FROM audit_event
       ${whereSql}
       ORDER BY id ASC`,
    params,
  );

  // 3) 重算子链 prev_hash 指针 + HMAC 签名
  const secret = opts.secret ?? process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret';
  const crypto = await import('node:crypto');
  const hmac = (data: string) =>
    crypto.createHmac('sha256', secret).update(data, 'utf8').digest('hex');

  const action_counts: Record<string, number> = {};
  let expectedPrev: string | null = null;
  const rangeEvents = rows.rows;
  for (const r of rangeEvents) {
    action_counts[r.action] = (action_counts[r.action] ?? 0) + 1;
    if (r.prev_hash !== expectedPrev) {
      return {
        ok: false,
        total: total_in_db,
        total_in_db,
        range_total: rangeEvents.length,
        first_bad_id: r.id,
        reason: `prev_hash mismatch in range: expected ${expectedPrev ?? 'null'}, got ${r.prev_hash ?? 'null'}`,
        filter,
        action_counts,
        first_event_id: rangeEvents[0]?.id,
        last_event_id: rangeEvents[rangeEvents.length - 1]?.id,
      } as VerifyChainDetailedResult;
    }
    const expectedSig = hmac(r.payload_sha256);
    if (r.signature !== expectedSig) {
      return {
        ok: false,
        total: total_in_db,
        total_in_db,
        range_total: rangeEvents.length,
        first_bad_id: r.id,
        reason: 'signature mismatch in range (payload tampered or wrong secret)',
        filter,
        action_counts,
        first_event_id: rangeEvents[0]?.id,
        last_event_id: rangeEvents[rangeEvents.length - 1]?.id,
      } as VerifyChainDetailedResult;
    }
    expectedPrev = r.payload_sha256;
  }

  return {
    ok: true,
    total: total_in_db,
    total_in_db,
    range_total: rangeEvents.length,
    filter,
    action_counts,
    first_event_id: rangeEvents[0]?.id,
    last_event_id: rangeEvents[rangeEvents.length - 1]?.id,
  } as VerifyChainDetailedResult;
}

/**
 * 便捷包装：直接重导出 storage/audit 的全链 verifyChain
 * （任务 13 step 1 验收要求）。
 */
export const verifyChainAll = _verifyChain;
export type { _VerifyChainResult as VerifyChainAllResult };
