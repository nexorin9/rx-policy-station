/**
 * rx-policy-station · mock-adapter · cache
 *
 * Hot-reload 缓存：
 *   - 启动时同步拉取一次 backend /v1/rules/active
 *   - 30s 轮询一次；失败时延用旧缓存 + 记录 last_error
 *   - 提供 getActiveSnapshot() 给评估路径使用
 *
 * 注意：mock-adapter 不连数据库；策略完全基于 backend 暴露的 REST 端点。
 */

import type { EvalCandidate } from './eval';

export interface ActiveRulesetSnapshot {
  rules: EvalCandidate[];
  generated_at: string;
  ruleset_version: string;
}

interface CacheState {
  snapshot: ActiveRulesetSnapshot | null;
  lastFetchedAt: string | null;
  lastError: string | null;
  fetchCount: number;
}

const POLL_INTERVAL_MS = Number(process.env.ADAPTER_POLL_INTERVAL_MS ?? 30_000);

export class RulesetCache {
  private state: CacheState = {
    snapshot: null,
    lastFetchedAt: null,
    lastError: null,
    fetchCount: 0,
  };

  private timer: NodeJS.Timeout | null = null;
  private readonly backendBase: string;
  private readonly adapterToken: string;

  constructor(opts: { backendBase: string; adapterToken: string }) {
    this.backendBase = opts.backendBase.replace(/\/$/, '');
    this.adapterToken = opts.adapterToken;
  }

  /** 立即同步拉取一次 */
  async fetchOnce(): Promise<ActiveRulesetSnapshot> {
    const url = `${this.backendBase}/v1/rules/active?limit=1000`;
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Adapter-Token': this.adapterToken,
          'Accept': 'application/json',
        },
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`backend responded ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = (await res.json()) as ActiveRulesetSnapshot;
      this.state = {
        snapshot: data,
        lastFetchedAt: new Date().toISOString(),
        lastError: null,
        fetchCount: this.state.fetchCount + 1,
      };
      return data;
    } catch (e) {
      this.state = {
        ...this.state,
        lastError: `fetch @ ${t0}: ${(e as Error).message}`,
      };
      throw e;
    }
  }

  /** 启动 30s 轮询（同时立即触发一次 fetchOnce） */
  start(): void {
    if (this.timer) return;
    void this.fetchOnce().catch(() => {
      /* 首次拉取失败时延用 null；下一轮轮询重试 */
    });
    this.timer = setInterval(() => {
      void this.fetchOnce().catch(() => {
        /* 保留旧缓存 + last_error */
      });
    }, POLL_INTERVAL_MS);
    // 测试期间允许进程退出
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 获取当前缓存（可能为 null：首次拉取失败时） */
  getSnapshot(): ActiveRulesetSnapshot | null {
    return this.state.snapshot;
  }

  getStatus() {
    return {
      snapshot: this.state.snapshot,
      lastFetchedAt: this.state.lastFetchedAt,
      lastError: this.state.lastError,
      fetchCount: this.state.fetchCount,
      pollIntervalMs: POLL_INTERVAL_MS,
    };
  }
}