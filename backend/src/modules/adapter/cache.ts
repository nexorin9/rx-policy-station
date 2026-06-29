/**
 * rx-policy-station · backend/modules/adapter · cache
 *
 * 适配器端 active 规则集缓存（task 24）：
 *   - 30s TTL 拉取 /v1/rules/active
 *   - mock-adapter 进程启动时调用 prime() 预热
 *   - 周期性调用 refresh() 维持新鲜度（hot-reload 兜底，弥补 push 失败 / 错过）
 *   - 提供 getActiveRules() 同步获取当前快照（带版本指纹）
 *
 * 设计要点：
 *   - 纯进程内缓存（无 Redis 等外部依赖），mock-adapter 独立进程独占
 *   - 拉取失败时延用旧缓存（不抛错），便于 mock-adapter 持续提供评估
 *   - 暴露 fingerprint（ruleset_version）让 mock-adapter 端可判断是否需重拉
 *
 * 与 publisher.ts 配合：
 *   - publishVersion 走 push 模式主动通知，mock-adapter 收到 POST /push 时
 *     应立即调用 invalidate() 让下一次 getActiveRules() 重拉
 *   - 此处不直接处理 push（避免循环依赖）；mock-adapter 端串接即可
 */

import type { ActiveRuleSummary, ActiveRulesetSnapshot } from './poller';

const DEFAULT_TTL_MS = Number(process.env.ADAPTER_CACHE_TTL_MS ?? 30_000);

interface CachedSnapshot {
  snapshot: ActiveRulesetSnapshot;
  fetched_at: number;
}

let _cache: CachedSnapshot | null = null;
let _fetchInFlight: Promise<ActiveRulesetSnapshot> | null = null;

/** 默认拉取函数（mock-adapter 端注入；测试时可替换） */
export type FetchActiveFn = () => Promise<ActiveRulesetSnapshot>;

const defaultFetch: FetchActiveFn = async () => {
  // 真实环境由 mock-adapter 端注入；此处仅暴露接口
  throw new Error(
    'no default fetch implementation: AdapterCache requires fetchActive to be injected (mock-adapter 端注入)',
  );
};

let _fetchActive: FetchActiveFn = defaultFetch;

/** 注入 active 规则集拉取实现（mock-adapter 启动时调用） */
export function setFetchActive(fn: FetchActiveFn): void {
  _fetchActive = fn;
}

/** 直接设置快照（mock-adapter 在收到 push 通知后若已主动拉取，可直接写入） */
export function setActiveSnapshot(snapshot: ActiveRulesetSnapshot): void {
  _cache = { snapshot, fetched_at: Date.now() };
}

/** 主动失效缓存（push 通知 → 立即失效） */
export function invalidate(): void {
  _cache = null;
}

/** 当前是否已缓存 */
export function hasActiveCache(): boolean {
  return _cache !== null;
}

/** 当前缓存的 ruleset_version（无则 null） */
export function cachedFingerprint(): string | null {
  return _cache?.snapshot.ruleset_version ?? null;
}

/** 拉取一次（带 in-flight 去重：多个并发 refresh 共用同一次 HTTP 调用） */
export async function refresh(
  opts: { ttlMs?: number; force?: boolean } = {},
): Promise<ActiveRulesetSnapshot> {
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
  const now = Date.now();

  // 命中缓存且未过期 + 非强制刷新 → 直接返回
  if (!opts.force && _cache && now - _cache.fetched_at < ttl) {
    return _cache.snapshot;
  }

  // 复用 in-flight 调用（避免并发重复拉取）
  if (_fetchInFlight) {
    return _fetchInFlight;
  }

  _fetchInFlight = (async () => {
    try {
      const snap = await _fetchActive();
      _cache = { snapshot: snap, fetched_at: Date.now() };
      return snap;
    } finally {
      _fetchInFlight = null;
    }
  })();

  return _fetchInFlight;
}

/** 进程启动预热（拉一次塞入缓存；失败不抛错） */
export async function prime(opts: { ttlMs?: number } = {}): Promise<ActiveRulesetSnapshot | null> {
  try {
    return await refresh({ ttlMs: opts.ttlMs, force: true });
  } catch {
    return null;
  }
}

/**
 * 同步获取当前缓存（无则返回 null，不抛错）。
 * 供 mock-adapter 在评估时无阻塞地取一份最新规则集。
 */
export function getActiveRules(): ActiveRulesetSnapshot | null {
  return _cache?.snapshot ?? null;
}

/** 按 drug_code + department_code 取候选规则（与 poller.preselectCandidates 行为一致） */
export function getCandidates(args: { drug_code: string; department_code: string }): ActiveRuleSummary[] {
  const snap = getActiveRules();
  if (!snap) return [];
  return snap.rules.filter((rule) => {
    const codes = rule.target_codes ?? [];
    const depts = rule.target_departments ?? [];
    const drugMatch = codes.length === 0 || codes.includes(args.drug_code);
    const deptMatch = depts.length === 0 || depts.includes(args.department_code);
    return drugMatch && deptMatch;
  });
}

/** 清空全部（仅测试用） */
export function _resetCacheForTests(): void {
  _cache = null;
  _fetchInFlight = null;
  _fetchActive = defaultFetch;
}

/** 默认 TTL（ms） */
export const ADAPTER_CACHE_TTL_MS = DEFAULT_TTL_MS;
