/**
 * rx-policy-station · backend/modules/versioning/diff
 * 字段级 deep diff：比较两个 rule body JSON，返回结构化 {added, removed, changed}。
 *
 * 设计要点：
 *   - 路径用 JSON Pointer 风格（"a.b[0].c"）—— 便于前端 DiffView 字段高亮 + 跳转
 *   - 仅跟踪「值变化」，不跟踪类型/顺序变化
 *   - 数组按位置（index）比较；位置变化视同值变化（不复用 git diff 的 LCS 语义）
 */
export type DiffValue = string | number | boolean | null | DiffObject | DiffArray;
export interface DiffObject {
  [key: string]: DiffValue;
}
export type DiffArray = DiffValue[];

export type DiffPath = string;

export type DiffEntry =
  | { kind: 'added'; path: DiffPath; value: DiffValue }
  | { kind: 'removed'; path: DiffPath; value: DiffValue }
  | { kind: 'changed'; path: DiffPath; from: DiffValue; to: DiffValue };

export interface DiffResult {
  added: Array<{ path: DiffPath; value: DiffValue }>;
  removed: Array<{ path: DiffPath; value: DiffValue }>;
  changed: Array<{ path: DiffPath; from: DiffValue; to: DiffValue }>;
  /** added + removed + changed 总数（仅做统计/性能用途） */
  total: number;
}

/** 仅 kind='changed' 的 entry（用于 narrow） */
type ChangedEntry = Extract<DiffEntry, { kind: 'changed' }>;
type AddedEntry = Extract<DiffEntry, { kind: 'added' }>;
type RemovedEntry = Extract<DiffEntry, { kind: 'removed' }>;

/** 深度相等：JSON 值比较（按 canonicalize 后的语义） */
function deepEqual(a: DiffValue | undefined, b: DiffValue | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ao = a as DiffObject;
    const bo = b as DiffObject;
    const ak = Object.keys(ao).sort();
    const bk = Object.keys(bo).sort();
    if (ak.length !== bk.length) return false;
    for (let i = 0; i < ak.length; i++) {
      if (ak[i] !== bk[i]) return false;
      if (!deepEqual(ao[ak[i]!]!, bo[ak[i]!]!)) return false;
    }
    return true;
  }
  return false;
}

/** 把 undefined 视为不存在（与 canonicalize 行为一致） */
function isUnset(v: unknown): boolean {
  return v === undefined;
}

/** 递归遍历，输出 added/removed/changed 列表 */
function walk(
  path: string,
  a: unknown,
  b: unknown,
  out: { added: AddedEntry[]; removed: RemovedEntry[]; changed: ChangedEntry[] },
): void {
  if (isUnset(a) && isUnset(b)) return;
  if (isUnset(a)) {
    out.added.push({ kind: 'added', path, value: b as DiffValue });
    return;
  }
  if (isUnset(b)) {
    out.removed.push({ kind: 'removed', path, value: a as DiffValue });
    return;
  }
  // 都是对象 → 递归
  if (
    typeof a === 'object' && a !== null && !Array.isArray(a) &&
    typeof b === 'object' && b !== null && !Array.isArray(b)
  ) {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keys = new Set<string>([...Object.keys(ao), ...Object.keys(bo)]);
    for (const k of Array.from(keys).sort()) {
      walk(path ? `${path}.${k}` : k, ao[k], bo[k], out);
    }
    return;
  }
  // 都是数组 → 按位置
  if (Array.isArray(a) && Array.isArray(b)) {
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      walk(`${path}[${i}]`, a[i], b[i], out);
    }
    return;
  }
  // primitive / 类型不一致 → changed
  if (!deepEqual(a as DiffValue, b as DiffValue)) {
    out.changed.push({ kind: 'changed', path, from: a as DiffValue, to: b as DiffValue });
  }
}

/** 顶层 deep diff API。空入参视为空对象。 */
export function deepDiff(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
): DiffResult {
  const added: AddedEntry[] = [];
  const removed: RemovedEntry[] = [];
  const changed: ChangedEntry[] = [];
  walk('', a ?? null, b ?? null, { added, removed, changed });
  // 重新投影成不含 kind 字段的纯数据（公开 API 更易用）
  return {
    added: added.map((e) => ({ path: e.path, value: e.value })),
    removed: removed.map((e) => ({ path: e.path, value: e.value })),
    changed: changed.map((e) => ({ path: e.path, from: e.from, to: e.to })),
    total: added.length + removed.length + changed.length,
  };
}

/** 简化版：仅返回是否有差异（不构造列表） */
export function hasDiff(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
): boolean {
  return deepDiff(a, b).total > 0;
}
