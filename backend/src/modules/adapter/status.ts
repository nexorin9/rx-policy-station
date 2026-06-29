/**
 * rx-policy-station · backend/modules/adapter · status
 *
 * 状态聚合：基于 last_heartbeat 推导 online / degraded / offline。
 * disabled 由 enabled=FALSE 直接表达，不参与时效聚合。
 *
 * 阈值（与 types.ts HEARTBEAT_THRESHOLDS_MS 对齐）：
 *   - last_heartbeat 在 5 分钟内       → online
 *   - last_heartbeat 5–30 分钟         → degraded
 *   - last_heartbeat > 30 分钟或 NULL  → offline
 *   - enabled=FALSE                     → disabled
 *
 * 衍生：未下发规则数 = 当前 active 规则集中，未被任一 online 适配器 last_pulled_version 命中的数量
 */

import type { PoolClient } from 'pg';
import {
  HEARTBEAT_THRESHOLDS_MS,
  type AdapterRow,
  type AdapterStatus,
  type AdapterStatusSummary,
} from './types';

/** 根据 last_heartbeat + enabled 推导运行态 status */
export function deriveStatus(
  row: Pick<AdapterRow, 'enabled' | 'last_heartbeat'>,
  now: Date = new Date(),
): AdapterStatus {
  if (!row.enabled) return 'disabled';
  if (!row.last_heartbeat) return 'offline';
  const last = new Date(row.last_heartbeat).getTime();
  if (Number.isNaN(last)) return 'offline';
  const delta = now.getTime() - last;
  if (delta <= HEARTBEAT_THRESHOLDS_MS.ONLINE) return 'online';
  if (delta <= HEARTBEAT_THRESHOLDS_MS.DEGRADED) return 'degraded';
  return 'offline';
}

/** 列出当前所有 active rules 的 version_hash（运行态） */
async function listActiveRuleHashes(client: PoolClient): Promise<string[]> {
  const r = await client.query<{ version_hash: string }>(
    `SELECT v.version_hash
       FROM rule_active_pointer p
       JOIN rule_version v ON v.version_hash = p.version_hash`,
  );
  return r.rows.map((x) => x.version_hash);
}

/** 计算所有 active 规则中，未被任一 online 适配器 last_pulled_version 命中的数量 */
export async function countUnpushedRules(
  client: PoolClient,
  rows: AdapterRow[],
  now: Date = new Date(),
): Promise<number> {
  const onlineHashes = new Set<string>();
  for (const r of rows) {
    if (deriveStatus(r, now) === 'online' && r.last_pulled_version) {
      onlineHashes.add(r.last_pulled_version);
    }
  }
  // 若无 online 适配器 → 所有 active 视为未下发
  if (onlineHashes.size === 0) {
    const active = await listActiveRuleHashes(client);
    return active.length;
  }
  const active = await listActiveRuleHashes(client);
  return active.filter((h) => !onlineHashes.has(h)).length;
}

/** 聚合状态面板数据 */
export async function summarizeStatus(
  client: PoolClient,
  rows: AdapterRow[],
  now: Date = new Date(),
): Promise<AdapterStatusSummary> {
  const summary: AdapterStatusSummary = {
    total: rows.length,
    online: 0,
    degraded: 0,
    offline: 0,
    disabled: 0,
    unpushed_rules: 0,
    by_protocol: { fhir: 0, proprietary: 0, hl7v2: 0, webhook: 0 },
    generated_at: now.toISOString(),
  };
  for (const r of rows) {
    const s = deriveStatus(r, now);
    summary[s] += 1;
    summary.by_protocol[r.protocol] += 1;
  }
  summary.unpushed_rules = await countUnpushedRules(client, rows, now);
  return summary;
}

/** 按运行态 status 过滤（衍生） */
export function filterByDerivedStatus(
  rows: AdapterRow[],
  status: AdapterStatus,
  now: Date = new Date(),
): AdapterRow[] {
  return rows.filter((r) => deriveStatus(r, now) === status);
}