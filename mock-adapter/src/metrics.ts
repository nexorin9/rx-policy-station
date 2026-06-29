/**
 * rx-policy-station · mock-adapter · metrics
 *
 * 简单 in-memory 计数器；不接 Prometheus / StatsD，纯本地观测。
 *   - total_requests   累计请求数
 *   - blocked / warned / info / passed  各 verdict 命中次数
 *   - rule_hits_total 累计规则命中次数
 *   - started_at      进程启动时间
 */

const startedAt = new Date().toISOString();

const counters = {
  total_requests: 0,
  by_protocol: { fhir: 0, proprietary: 0 } as Record<string, number>,
  by_verdict: { block: 0, warn: 0, info: 0, pass: 0 },
  rule_hits_total: 0,
  cache_fetch_total: 0,
  cache_fetch_errors: 0,
  eval_errors_total: 0,
};

export type Verdict = 'block' | 'warn' | 'info' | 'pass';

export function recordRequest(protocol: 'fhir' | 'proprietary'): void {
  counters.total_requests += 1;
  counters.by_protocol[protocol] = (counters.by_protocol[protocol] ?? 0) + 1;
}

export function recordVerdict(verdict: Verdict): void {
  counters.by_verdict[verdict] += 1;
}

export function recordRuleHits(count: number): void {
  counters.rule_hits_total += count;
}

export function recordEvalError(): void {
  counters.eval_errors_total += 1;
}

export function recordCacheFetch(success: boolean): void {
  counters.cache_fetch_total += 1;
  if (!success) counters.cache_fetch_errors += 1;
}

export function getMetrics() {
  return {
    started_at: startedAt,
    counters: { ...counters },
    uptime_seconds: Math.round((Date.now() - new Date(startedAt).getTime()) / 1000),
  };
}