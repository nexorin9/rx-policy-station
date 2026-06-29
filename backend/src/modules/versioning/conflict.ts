/**
 * rx-policy-station · backend/modules/versioning/conflict
 * 3-way merge 冲突检测 + 自动合并判定。
 *
 * 冲突策略（与 task 25 对齐）：
 *   CONFLICT_PATHS 严重语义字段 —— 两端同时改且值不同时 → 冲突，等待人工裁决
 *     - severity         （block / warn / pass —— 决策强弱的根本依据）
 *     - message_template （临床药师向用户展示的拦截话术 —— 不可机器拍板）
 *     - target_codes     （作用药品列表 —— 错配可能导致规则漏拦/误拦）
 *
 *   AUTO_MERGE_PATHS 纯参数字段 —— 两端同时改但值不同时 → 自动合并（first-side wins）
 *     - effective_from / effective_to     （生效时间窗）
 *     - requires_signoff                  （是否需签核，bool 调整）
 *     - knowledge_source / knowledge_version  （知识库来源/版本号）
 *     - target_departments                （作用科室 —— 集合 union 后排序，差异可接受）
 *
 *   其他字段：3-way 标准语义（仅一边改 → 取该边；两边都改且同值 → 取该值；不同值 → 冲突）
 */

import { deepDiff, type DiffResult } from './diff';

/** 3-way merge 冲突描述 */
export interface MergeConflict3Way {
  /** JSON Pointer 风格路径（如 "severity" / "when.dose_limit"） */
  path: string;
  /** 共同祖先处的值（null 表示 ancestor 不含此字段） */
  ancestor_value: unknown;
  /** a 侧的值 */
  a_value: unknown;
  /** b 侧的值 */
  b_value: unknown;
  /** 冲突分类 */
  category: 'semantic' | 'auto_merge' | 'other';
  /** 描述（人类可读，便于 UI 展示） */
  reason: string;
}

/** 3-way merge 结果 */
export interface ThreeWayMergeResult {
  ok: boolean;
  /** 仅 ok=true 时有值：合并后的 body */
  merged_body?: Record<string, unknown>;
  /** 仅 ok=true 时有值：合并后新建的 rule_version.version_hash */
  merged_version_hash?: string;
  /** 冲突列表（结构化，便于前端字段高亮） */
  conflicts: MergeConflict3Way[];
  /** 祖先 hash（可能为 null：两条版本链无交集） */
  ancestor_hash: string | null;
  a_hash: string;
  b_hash: string;
  rule_id: string;
  audit_event_id?: number;
}

/** 严重语义字段：冲突需人工裁决 */
export const CONFLICT_PATHS: ReadonlySet<string> = new Set([
  'severity',
  'message_template',
  'target_codes',
]);

/** 纯参数字段：自动合并（first-side wins / 集合 union） */
export const AUTO_MERGE_PATHS: ReadonlySet<string> = new Set([
  'effective_from',
  'effective_to',
  'requires_signoff',
  'knowledge_source',
  'knowledge_version',
  'target_departments',
]);

/**
 * 数组型 AUTO_MERGE 字段：合并策略为「集合 union + 排序」，
 * 而非「first-side wins」，避免一边的科室/药品被另一边的版本误删。
 */
export const AUTO_MERGE_ARRAY_PATHS: ReadonlySet<string> = new Set([
  'target_departments',
]);

/** 内部工具：取值的「标准化」形态用于 deepEqual 比较 */
function canonicalize(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null) return null;
  if (typeof v === 'number' && Number.isNaN(v)) return null;
  return v;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

/** 递归遍历 body，对每个「叶子字段」做 3-way merge 决策。
 *
 * 决策表（按字段是否在 CONFLICT_PATHS / AUTO_MERGE_PATHS）：
 *   | ancestor | a     | b     | 决策                              |
 *   |----------|-------|-------|-----------------------------------|
 *   | =        | =     | =     | 取该值（无变化）                  |
 *   | =        | ≠     | =     | 取 a（仅 a 改）                   |
 *   | =        | =     | ≠     | 取 b（仅 b 改）                   |
 *   | =        | ≠     | ≠     | 视字段类型处理（见下）            |
 *   | ≠        | ≠     | =     | 视 ancestor 是否存在：若 ancestor 无字段 → a/b 单边改，按 a 处理 |
 *   | ≠        | =     | ≠     | 同上                              |
 *   | ≠        | ≠     | ≠     | 视字段类型处理                    |
 *   | ≠        | ≠     | =     | 等等                              |
 *
 * 当 ancestor 缺少某字段、a/b 中至少一边有该字段时，按 2-way 处理：
 *   - 双方都缺 → 跳过
 *   - 仅 a 有 → 取 a
 *   - 仅 b 有 → 取 b
 *   - 双方都有但不同 → 按字段分类
 *
 * 简化实现：用「值在不在 ancestor 中出现」近似判断「是否变化」。
 */
function mergeBodies(
  ancestor: Record<string, unknown>,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): { merged: Record<string, unknown>; conflicts: MergeConflict3Way[] } {
  const merged: Record<string, unknown> = {};
  const conflicts: MergeConflict3Way[] = [];

  // 全部 key：ancestor + a + b 去重
  const keys = new Set<string>([
    ...Object.keys(ancestor),
    ...Object.keys(a),
    ...Object.keys(b),
  ]);

  for (const k of Array.from(keys).sort()) {
    const av = a[k];
    const bv = b[k];
    const baseV = ancestor[k];

    const aHas = k in a;
    const bHas = k in b;
    const baseHas = k in ancestor;

    // case: 三边都相同
    if (deepEqual(av, bv) && deepEqual(av, baseV)) {
      merged[k] = av;
      continue;
    }

    // case: a == base, b != base → 仅 b 改
    if (aHas && bHas && baseHas && deepEqual(av, baseV) && !deepEqual(bv, baseV)) {
      merged[k] = bv;
      continue;
    }
    if (aHas && bHas && baseHas && !deepEqual(av, baseV) && deepEqual(bv, baseV)) {
      merged[k] = av;
      continue;
    }

    // case: 双方都改
    if (aHas && bHas && !deepEqual(av, bv)) {
      // 子情形 1：双方都改但改到同一值 → 自动合并
      if (deepEqual(av, bv)) {
        merged[k] = av;
        continue;
      }
      // 子情形 2：CONFLICT_PATHS → 冲突
      if (CONFLICT_PATHS.has(k)) {
        conflicts.push({
          path: k,
          ancestor_value: baseV ?? null,
          a_value: av,
          b_value: bv,
          category: 'semantic',
          reason: `字段 ${k} 属于严重语义字段，两侧修改为不同值，需人工裁决`,
        });
        continue;
      }
      // 子情形 3：AUTO_MERGE_PATHS（数组型 union；标量 first-side wins）
      if (AUTO_MERGE_PATHS.has(k)) {
        if (AUTO_MERGE_ARRAY_PATHS.has(k) && Array.isArray(av) && Array.isArray(bv)) {
          const union = Array.from(
            new Set<string>([
              ...(av as unknown[]).map((x) => JSON.stringify(canonicalize(x))),
              ...(bv as unknown[]).map((x) => JSON.stringify(canonicalize(x))),
            ]),
          )
            .map((s) => JSON.parse(s))
            .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
          merged[k] = union;
        } else {
          // 标量 first-side wins（a 在前，b 在后）
          merged[k] = av;
        }
        continue;
      }
      // 子情形 4：其他字段（既不在 CONFLICT 也不在 AUTO_MERGE） → 也视作冲突
      // 这样保守：未知字段如果双方改到不同值，必须人工处理
      conflicts.push({
        path: k,
        ancestor_value: baseV ?? null,
        a_value: av,
        b_value: bv,
        category: 'other',
        reason: `字段 ${k} 双方修改为不同值，未在自动合并白名单中`,
      });
      continue;
    }

    // case: 仅一边有，另一边缺
    if (aHas && !bHas) {
      if (!baseHas || !deepEqual(av, baseV)) {
        // a 单独新增/修改
        merged[k] = av;
      } else {
        // a 与 base 相同，b 删了 → 取 a（保守不删）
        merged[k] = av;
      }
      continue;
    }
    if (bHas && !aHas) {
      if (!baseHas || !deepEqual(bv, baseV)) {
        merged[k] = bv;
      } else {
        merged[k] = bv;
      }
      continue;
    }

    // case: 双方都缺，仅 ancestor 有
    if (!aHas && !bHas && baseHas) {
      // 双方都未改 ancestor → 不写入（ancestor 的字段会被 default 处理）
      continue;
    }
  }
  return { merged, conflicts };
}

/** 快速判断 merge 是否会产生冲突（不构造完整 merged body，用于 UI 预检） */
export function detectConflicts(
  ancestor: Record<string, unknown>,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): MergeConflict3Way[] {
  return mergeBodies(ancestor, a, b).conflicts;
}

/** 暴露内部 mergeBodies 给 merge.ts 使用（必须导出，否则 3-way 落盘失败） */
export { mergeBodies };

/** 递归深比较 body 是否相等（用 diff 工具，保证语义一致） */
export function bodiesEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const d: DiffResult = deepDiff(a, b);
  return d.total === 0;
}
