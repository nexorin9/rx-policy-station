import { CSSProperties } from 'react';
import { Badge } from './Badge';

/**
 * MergeBadge — visual marker for a `rule_version` that was created by
 * a 3-way merge (backend versioning.merge task 25).
 *
 * In the parent-pointer linked list model, a merge node has
 * `parent_hashes.length > 1`. We surface that as a small purple pill
 * with a tooltip explaining what it means, so reviewers can spot
 * non-linear history at a glance.
 */

export interface MergeBadgeProps {
  /** Number of distinct parents this node merges from. Defaults to 2 if omitted. */
  parentCount?: number;
  /** When false, the badge is not rendered (parentCount === 1). */
  visible?: boolean;
  style?: CSSProperties;
}

const wrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '0.125rem 0.5rem',
  borderRadius: 999,
  background: '#ede9fe',
  color: '#5b21b6',
  border: '1px solid #c4b5fd',
  fontSize: '0.6875rem',
  fontWeight: 600,
  letterSpacing: 0.3,
};

const dotStyle: CSSProperties = {
  display: 'inline-block',
  width: 6,
  height: 6,
  borderRadius: '50%',
  background: '#7c3aed',
};

export function MergeBadge({
  parentCount = 2,
  visible = true,
  style,
}: MergeBadgeProps) {
  if (!visible) return null;
  const title = `merge 节点：${parentCount} 个父版本合并`;
  return (
    <span
      style={{ ...wrapStyle, ...style }}
      data-testid="merge-badge"
      data-parent-count={parentCount}
      title={title}
      aria-label={title}
    >
      <span style={dotStyle} aria-hidden />
      <span>merge · {parentCount}-way</span>
    </span>
  );
}

/**
 * Decide whether a given RuleVersion should be rendered as a merge node.
 * Centralised here so the version tree page and any future timeline view
 * agree on the rule.
 *
 * Heuristic: `parent_hashes.length > 1` ⇒ merge node.
 *
 * If the backend later attaches an explicit `is_merge` field, prefer that.
 */
export function isMergeVersion(
  v: { parent_hashes: string[]; is_merge?: boolean },
): boolean {
  if (typeof v.is_merge === 'boolean') return v.is_merge;
  return v.parent_hashes.length > 1;
}

/**
 * Re-export `Badge` so consumers can grab both from the same import path
 * without us growing a second barrel. Keeps the surface small.
 */
export { Badge as MergeSiblingBadge };
