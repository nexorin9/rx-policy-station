/**
 * rx-policy-station · backend/modules/adapter · poller
 *
 * Hot-reload 缓存：mock-adapter 进程启动时 + 30s 轮询拉取当前 active 规则集；
 * 当 backend 推出版本（task 24 publisher.ts 联动）时，由 mock-adapter 在
 * 下一轮 poll 周期内看到新版本。
 *
 * 注意：本文件定义 *策略*（拉取 / 缓存 / 失效），实际 HTTP 客户端由 mock-adapter
 * 实现；本模块为 backend 提供「规则集拉取端点 /v1/rules/active」的查询能力。
 */

import type { PoolClient } from 'pg';
import { getOperationalActive } from '../versioning/rollback';

/** 单条规则集的精简投影（mock-adapter 评估所需） */
export interface ActiveRuleSummary {
  rule_id: string;
  rule_name: string;
  category: string;
  severity: 'block' | 'warn' | 'info' | 'pass';
  target_codes: string[];
  target_departments: string[];
  version_hash: string;
  content_address: string;
  body: Record<string, unknown>;
}

/** 全部 active 规则集（运行态） */
export interface ActiveRulesetSnapshot {
  rules: ActiveRuleSummary[];
  generated_at: string;
  /** mock-adapter 端缓存的 version（便于判断是否需刷新） */
  ruleset_version: string;
}

/** 加载全部 active 规则集（运行态） */
export async function loadActiveRuleset(
  client: PoolClient,
  limit: number = 1000,
): Promise<ActiveRulesetSnapshot> {
  const r = await client.query<{
    rule_id: string;
    rule_name: string;
    category: string;
    severity: 'block' | 'warn' | 'info' | 'pass';
    target_codes: string[];
    target_departments: string[];
    version_hash: string;
    content_address: string;
    body: Record<string, unknown>;
  }>(
    `SELECT v.rule_id,
            d.name as rule_name,
            d.category,
            d.severity,
            d.target_codes,
            d.target_departments,
            v.version_hash,
            v.content_address,
            v.body
       FROM rule_active_pointer p
       JOIN rule_version v ON v.version_hash = p.version_hash
       JOIN rule_definition d ON d.id = v.rule_id
       ORDER BY d.category, v.created_at
       LIMIT $1`,
    [limit],
  );

  const rules = r.rows.map((row) => ({
    rule_id: row.rule_id,
    rule_name: row.rule_name,
    category: row.category,
    severity: row.severity,
    target_codes: row.target_codes ?? [],
    target_departments: row.target_departments ?? [],
    version_hash: row.version_hash,
    content_address: row.content_address,
    body: row.body ?? {},
  }));

  // ruleset_version: 把所有 version_hash 排序后 hash，反映「当前规则集指纹」
  // （简化：拼接排序后 version_hash 列表，再 SHA-256；由 mock-adapter 端比对）
  const fingerprint = rules.map((x) => x.version_hash).sort().join('|');

  return {
    rules,
    generated_at: new Date().toISOString(),
    ruleset_version: fingerprint,
  };
}

/** 按 drug_code + department_code 预筛选候选规则（减少评估次数） */
export function preselectCandidates(
  snapshot: ActiveRulesetSnapshot,
  args: { drug_code: string; department_code: string },
): ActiveRuleSummary[] {
  return snapshot.rules.filter((rule) => {
    const codes = rule.target_codes ?? [];
    const depts = rule.target_departments ?? [];
    // 命中条件：drug_code 在 target_codes 中 OR target_codes 为空（通配）
    //           且 department_code 在 target_departments 中 OR target_departments 为空（通配）
    const drugMatch = codes.length === 0 || codes.includes(args.drug_code);
    const deptMatch = depts.length === 0 || depts.includes(args.department_code);
    return drugMatch && deptMatch;
  });
}

/** 单规则失效检查：判断规则是否已被运行态 active 指针指向 */
export async function isRuleActive(
  client: PoolClient,
  rule_id: string,
  version_hash: string,
): Promise<boolean> {
  const op = await getOperationalActive(client, rule_id);
  return op?.version_hash === version_hash;
}