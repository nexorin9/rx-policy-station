/**
 * rx-policy-station · shared · DSL 解析结果缓存（task 18）
 *
 * 用途：
 *  - 单条规则 rule.when 的 JSONLogic → AST 在同一规则被反复求值时复用
 *  - 缓存键 = canonicalize(rule.when) 的 SHA-256 hex
 *  - canonicalize 与 storage/versioning 的 content_address 算法同源，保证
 *    「同一语义表达式无论 key 顺序如何均命中同一缓存项」
 *  - 缓存命中即直接返回 AST，避免重复 parse 的 0.01-0.05ms 开销
 *
 * 缓存策略：
 *  - 简单 LRU + 上限（默认 256 条）
 *  - 命中/未命中分别计数，便于 perf 监控
 *  - 线程安全：JS 单线程，无需锁
 *
 * 与 task 14 / 18 perf 预算的关系：
 *  - task 14 的 perf.ts 跑 200 次 evaluate 同一规则，缓存命中减少 parse 开销
 *  - perf 目标 p95 < 5ms（含 cache miss 路径也能达成）
 */

import type { AstNode } from './ast';
import { canonicalizeToString, sha256Hex } from '../canonicalize';
import { parseExprSafe, type ParseError } from './parse';

export interface CacheStats {
  hits: number;
  misses: number;
  size: number;
  evictions: number;
}

export interface ParseCacheEntry {
  readonly hash: string;
  readonly ast: AstNode;
  readonly parseErrors: readonly ParseError[];
}

export interface ParseCacheOptions {
  /** 最大条目数（LRU 上限）；默认 256 */
  readonly maxEntries?: number;
}

export class AstParseCache {
  private readonly store = new Map<string, ParseCacheEntry>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private readonly maxEntries: number;

  constructor(options: ParseCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? 256;
  }

  /**
   * 拿一条 JSONLogic 表达式的解析后 AST；命中即返回缓存，未命中解析并写入。
   * 解析失败的表达式不入缓存（每次都重新跑解析，方便用户改正后立即生效）。
   */
  getOrParse(expr: unknown): ParseCacheEntry {
    const hash = hashExpr(expr);
    const cached = this.store.get(hash);
    if (cached) {
      this.hits += 1;
      // LRU bump: 移到末尾
      this.store.delete(hash);
      this.store.set(hash, cached);
      return cached;
    }
    this.misses += 1;
    const safe = parseExprSafe(expr);
    if (!safe.ok) {
      // 解析失败不入缓存（让用户修复后再尝试）
      const placeholder: ParseCacheEntry = {
        hash,
        ast: { kind: 'literal', value: false, path: '/__parse_failed__' } as AstNode,
        parseErrors: safe.errors,
      };
      return placeholder;
    }
    const entry: ParseCacheEntry = {
      hash,
      ast: safe.value,
      parseErrors: [],
    };
    if (this.store.size >= this.maxEntries) {
      // LRU 淘汰最旧（Map 保持插入顺序）
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.store.set(hash, entry);
    return entry;
  }

  /** 仅查命中；不存在返回 undefined（不写缓存） */
  peek(hash: string): ParseCacheEntry | undefined {
    const cached = this.store.get(hash);
    if (cached) {
      this.hits += 1;
      return cached;
    }
    this.misses += 1;
    return undefined;
  }

  stats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.store.size,
      evictions: this.evictions,
    };
  }

  clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }
}

/** 全局默认 cache（生产路径共用）；测试 / 评估可独立 new 一个隔离 */
export const defaultParseCache = new AstParseCache();

/**
 * 计算 JSONLogic 表达式的稳定 hash（与 content_address 同源）
 *  - 先 canonicalize（key 排序 + 剔除空字段）再 SHA-256
 *  - key 顺序无关 / null/undefined/空字段剔除 → 等价表达式 = 同 hash
 */
export function hashExpr(expr: unknown): string {
  return sha256Hex(canonicalizeToString(expr));
}