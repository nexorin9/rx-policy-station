/**
 * rx-policy-station · backend/modules/versioning/merge
 * 字段级 union 合并（task 5 的 2-way）+ task 25 的 3-way merge。
 *
 * 设计要点：
 *   - 2-way merge（mergeVersions）：同 key 同 value → 取该 value；同 key 异 value → 冲突；
 *     异 key → 各自合并。无冲突时落盘为 state=testing 的新 version。
 *   - 3-way merge（threeWayMergeVersions）：传入 a_hash、b_hash，自动找共同祖先
 *     （findCommonAncestor，按 git merge-base 语义取「最近共同祖先」），基于 ancestor 的
 *     字段级差量做 3-way 合并；冲突时返回 conflicts[]（不落盘），无冲突时落盘为
 *     state=testing 的新 version，parent=[a,b]。
 *   - 两者均同步追加 audit_event 'rule.merged'（payload 含 a/b hash、ancestor hash、冲突数）。
 */
import { contentAddress } from '@rxps/shared';
import type { PoolClient } from 'pg';
import { getVersion, createVersion } from '../storage/versioning';
import { appendAuditEvent } from '../storage/audit';
import {
  CONFLICT_PATHS,
  AUTO_MERGE_PATHS,
  mergeBodies,
  type MergeConflict3Way,
} from './conflict';

export interface MergeConflict {
  path: string;
  a_value: unknown;
  b_value: unknown;
}

export interface MergeResult {
  ok: boolean;
  /** 仅 ok=true 时有值：新 version 的 body */
  merged_body?: Record<string, unknown>;
  /** 仅 ok=true 时有值：合并后新建的 rule_version.version_hash */
  merged_version_hash?: string;
  /** 冲突列表：同 path 下两个值不同 */
  conflicts: MergeConflict[];
  rule_id: string;
  a_hash: string;
  b_hash: string;
  audit_event_id?: number;
}

/** 3-way merge 的扩展结果（含 ancestor 信息） */
export interface ThreeWayMergeResult {
  ok: boolean;
  /** 仅 ok=true 时有值：新 version 的 body */
  merged_body?: Record<string, unknown>;
  /** 仅 ok=true 时有值：合并后新建的 rule_version.version_hash */
  merged_version_hash?: string;
  /** 3-way 语义下的冲突（含 ancestor_value / category） */
  conflicts: MergeConflict3Way[];
  rule_id: string;
  a_hash: string;
  b_hash: string;
  /** 找到的最近共同祖先 hash（null = 无共同祖先） */
  ancestor_hash: string | null;
  /** 是否做了 3-way（true）还是降级到 2-way（false，因 ancestor 不存在） */
  used_3way: boolean;
  audit_event_id?: number;
}

/** 合并两个 body（纯函数，不写库） */
export function unionBodies(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  opts: { conflictPaths?: string[] } = {},
): { merged: Record<string, unknown>; conflicts: MergeConflict[] } {
  const watched = new Set(opts.conflictPaths ?? []);
  const out: Record<string, unknown> = {};
  const conflicts: MergeConflict[] = [];
  const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);

  for (const k of Array.from(keys).sort()) {
    const av = a[k];
    const bv = b[k];
    const bothPresent = k in a && k in b;
    if (bothPresent) {
      const same =
        JSON.stringify(canonicalPrimitive(av)) === JSON.stringify(canonicalPrimitive(bv));
      if (same) {
        out[k] = av;
      } else if (watched.has(k)) {
        // 标记为冲突路径 → 不论是否同值都视作冲突
        conflicts.push({ path: k, a_value: av, b_value: bv });
      } else {
        conflicts.push({ path: k, a_value: av, b_value: bv });
      }
    } else if (k in a) {
      out[k] = av;
    } else {
      out[k] = bv;
    }
  }
  return { merged: out, conflicts };
}

/** 把值规整为可 JSON 比较的形式（处理 undefined / NaN / Date 等） */
function canonicalPrimitive(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null) return null;
  if (typeof v === 'number' && Number.isNaN(v)) return null;
  return v;
}

/** 2-way merge：合并两个 version_hash；若无冲突则 INSERT 新 rule_version（state=testing） */
export async function mergeVersions(
  client: PoolClient,
  args: {
    rule_id: string;
    a_hash: string;
    b_hash: string;
    author: string;
    message?: string;
  },
): Promise<MergeResult> {
  const [aRow, bRow] = await Promise.all([
    getVersion(client, args.a_hash),
    getVersion(client, args.b_hash),
  ]);
  if (!aRow) throw new Error(`a_hash not found: ${args.a_hash}`);
  if (!bRow) throw new Error(`b_hash not found: ${args.b_hash}`);
  if (aRow.rule_id !== args.rule_id || bRow.rule_id !== args.rule_id) {
    throw new Error('a/b versions must belong to the same rule_id');
  }
  if (args.a_hash === args.b_hash) {
    return {
      ok: true,
      merged_body: aRow.body,
      merged_version_hash: aRow.version_hash,
      conflicts: [],
      rule_id: args.rule_id,
      a_hash: args.a_hash,
      b_hash: args.b_hash,
    };
  }

  const { merged, conflicts } = unionBodies(
    aRow.body as Record<string, unknown>,
    bRow.body as Record<string, unknown>,
    { conflictPaths: ['severity', 'message_template', 'target_codes'] },
  );

  if (conflicts.length > 0) {
    return {
      ok: false,
      conflicts,
      rule_id: args.rule_id,
      a_hash: args.a_hash,
      b_hash: args.b_hash,
    };
  }

  // 无冲突 → 落盘为新 version（state=testing，parent=[a,b]）
  const v = await createVersion(client, {
    rule_id: args.rule_id,
    body: merged,
    parent_hashes: [args.a_hash, args.b_hash],
    author: args.author,
    message: args.message ?? `merge ${args.a_hash.slice(0, 8)} + ${args.b_hash.slice(0, 8)}`,
    state: 'testing',
  });

  // 追加 rule.merged 审计事件
  const audit = await appendAuditEvent(client, {
    actor: args.author,
    action: 'rule.merged',
    rule_id: args.rule_id,
    version_hash: v.version_hash,
    payload: {
      a_hash: args.a_hash,
      b_hash: args.b_hash,
      merged_content_address: contentAddress(merged),
      conflict_count: 0,
      strategy: '2way',
    },
  });

  return {
    ok: true,
    merged_body: merged,
    merged_version_hash: v.version_hash,
    conflicts: [],
    rule_id: args.rule_id,
    a_hash: args.a_hash,
    b_hash: args.b_hash,
    audit_event_id: audit.id,
  };
}

// ============================================================================
// task 25 · 3-way merge
// ============================================================================

/**
 * 找两个 version_hash 的「最近共同祖先」（git merge-base 语义）。
 *
 * 算法：
 *   1) BFS 遍历 a 的父链（含 a 自身），记录每个 hash 的深度
 *   2) BFS 遍历 b 的父链（含 b 自身），第一个出现在 a 集合中的 hash 即为
 *      「最近共同祖先」（BFS 顺序保证深度最小）
 *
 * 返回：
 *   - 共同祖先 hash（最浅的）
 *   - null（无共同祖先：两条版本链完全独立）
 *
 * 注意：parent_hashes 是数组（merge 节点有 2 父），所以 BFS 而非简单线性向上。
 */
export async function findCommonAncestor(
  client: PoolClient,
  a_hash: string,
  b_hash: string,
): Promise<string | null> {
  if (a_hash === b_hash) return a_hash;

  // 收集 a 的祖先集合（hash → depth）
  const aAncestors = new Map<string, number>();
  const aQueue: Array<{ hash: string; depth: number }> = [{ hash: a_hash, depth: 0 }];
  while (aQueue.length > 0) {
    const { hash, depth } = aQueue.shift()!;
    if (aAncestors.has(hash)) continue; // 避免环
    aAncestors.set(hash, depth);
    const row = await getVersion(client, hash);
    if (!row) break;
    for (const p of row.parent_hashes ?? []) {
      if (!aAncestors.has(p)) {
        aQueue.push({ hash: p, depth: depth + 1 });
      }
    }
  }

  // BFS 遍历 b，第一个出现在 aAncestors 中的即为最近
  const bQueue: Array<{ hash: string; depth: number }> = [{ hash: b_hash, depth: 0 }];
  const bVisited = new Set<string>();
  while (bQueue.length > 0) {
    const { hash, depth } = bQueue.shift()!;
    if (bVisited.has(hash)) continue;
    bVisited.add(hash);
    if (aAncestors.has(hash)) {
      return hash;
    }
    const row = await getVersion(client, hash);
    if (!row) break;
    for (const p of row.parent_hashes ?? []) {
      if (!bVisited.has(p)) {
        bQueue.push({ hash: p, depth: depth + 1 });
      }
    }
  }

  return null;
}

/** 3-way merge 主函数：自动找祖先 + 冲突检测 + 自动合并 + 落盘
 *
 * 行为契约：
 *   - a_hash / b_hash 不可同 rule_id 校验
 *   - a_hash === b_hash → noop，直接返回该 hash
 *   - 自动调用 findCommonAncestor；若无祖先 → 抛 NoCommonAncestorError
 *   - 冲突列表来自 conflict.mergeBodies（CONFLICT_PATHS / AUTO_MERGE_PATHS 策略）
 *   - 无冲突时：创建 state=testing 的新 version（parent=[a,b]），写 rule.merged 审计
 */
export async function threeWayMergeVersions(
  client: PoolClient,
  args: {
    rule_id: string;
    a_hash: string;
    b_hash: string;
    author: string;
    message?: string;
  },
): Promise<ThreeWayMergeResult> {
  // 1) 校验 + 读取 a/b
  const [aRow, bRow] = await Promise.all([
    getVersion(client, args.a_hash),
    getVersion(client, args.b_hash),
  ]);
  if (!aRow) throw new Error(`a_hash not found: ${args.a_hash}`);
  if (!bRow) throw new Error(`b_hash not found: ${args.b_hash}`);
  if (aRow.rule_id !== args.rule_id || bRow.rule_id !== args.rule_id) {
    throw new Error('a/b versions must belong to the same rule_id');
  }

  // 2) 同 hash → noop
  if (args.a_hash === args.b_hash) {
    return {
      ok: true,
      merged_body: aRow.body as Record<string, unknown>,
      merged_version_hash: args.a_hash,
      conflicts: [],
      rule_id: args.rule_id,
      a_hash: args.a_hash,
      b_hash: args.b_hash,
      ancestor_hash: args.a_hash,
      used_3way: false,
    };
  }

  // 3) 找最近共同祖先
  const ancestorHash = await findCommonAncestor(client, args.a_hash, args.b_hash);
  if (!ancestorHash) {
    throw new NoCommonAncestorError(args.a_hash, args.b_hash);
  }
  const ancestorRow = await getVersion(client, ancestorHash);
  if (!ancestorRow) {
    throw new Error(`ancestor version disappeared: ${ancestorHash}`);
  }

  // 4) 3-way merge
  const aBody = aRow.body as Record<string, unknown>;
  const bBody = bRow.body as Record<string, unknown>;
  const baseBody = ancestorRow.body as Record<string, unknown>;

  const { merged, conflicts } = mergeBodies(baseBody, aBody, bBody);

  if (conflicts.length > 0) {
    return {
      ok: false,
      conflicts,
      rule_id: args.rule_id,
      a_hash: args.a_hash,
      b_hash: args.b_hash,
      ancestor_hash: ancestorHash,
      used_3way: true,
    };
  }

  // 5) 无冲突 → 落盘为 state=testing 新 version
  const v = await createVersion(client, {
    rule_id: args.rule_id,
    body: merged,
    parent_hashes: [args.a_hash, args.b_hash],
    author: args.author,
    message: args.message ?? `3way merge ${args.a_hash.slice(0, 8)} + ${args.b_hash.slice(0, 8)}`,
    state: 'testing',
  });

  // 6) 写 rule.merged 审计
  const audit = await appendAuditEvent(client, {
    actor: args.author,
    action: 'rule.merged',
    rule_id: args.rule_id,
    version_hash: v.version_hash,
    payload: {
      a_hash: args.a_hash,
      b_hash: args.b_hash,
      ancestor_hash: ancestorHash,
      merged_content_address: contentAddress(merged),
      conflict_count: 0,
      strategy: '3way',
    },
  });

  return {
    ok: true,
    merged_body: merged,
    merged_version_hash: v.version_hash,
    conflicts: [],
    rule_id: args.rule_id,
    a_hash: args.a_hash,
    b_hash: args.b_hash,
    ancestor_hash: ancestorHash,
    used_3way: true,
    audit_event_id: audit.id,
  };
}

/** 当 a / b 两条版本链无任何共同祖先时抛出 */
export class NoCommonAncestorError extends Error {
  constructor(public a_hash: string, public b_hash: string) {
    super(`no common ancestor between ${a_hash} and ${b_hash}`);
    this.name = 'NoCommonAncestorError';
  }
}

// 重新导出 conflict 模块的公共 API
export {
  CONFLICT_PATHS,
  AUTO_MERGE_PATHS,
  detectConflicts,
  type MergeConflict3Way,
} from './conflict';
