/**
 * Versioning & diff types — must match backend/src/modules/versioning/* contracts.
 * Used by /versions/:ruleId (task 12) and any future /branches/:name pages.
 */

/**
 * A single immutable rule version. Body is the canonicalized JSON of the rule
 * definition at the time the version was created.
 */
export interface RuleVersion {
  version_hash: string;
  rule_id: string;
  state: 'draft' | 'testing' | 'active' | 'retired';
  parent_hashes: string[];
  /**
   * When true, this version was produced by a 3-way merge
   * (see backend versioning/merge.ts task 25). Most code paths can
   * fall back to `parent_hashes.length > 1` if the backend does not
   * set this flag explicitly.
   */
  is_merge?: boolean;
  /** Optional human label for the merge source branch (e.g. "hotfix"). */
  merge_source_branch?: string | null;
  /** Approximate number of conflicts detected during merge (0 ⇒ clean merge). */
  merge_conflicts?: number;
  author: string | null;
  reviewer: string | null;
  message: string | null;
  content_address: string;
  created_at: string;
}

/**
 * Diff between two version bodies.
 *  - added: field paths present in `b` but not in `a`.
 *  - removed: field paths present in `a` but not in `b`.
 *  - changed: field paths whose value differs (also carries before/after).
 */
export interface VersionDiff {
  added: string[];
  removed: string[];
  changed: Array<{ path: string; before: unknown; after: unknown }>;
}

/**
 * Result of a rollback operation. Backend creates a *new* version pointing at
 * the historical target and retires the previously active one.
 */
export interface RollbackResult {
  new_version_hash: string;
  retired_version_hash: string | null;
  rule_id: string;
  audit_event_id: string;
}

export interface ListVersionsResponse {
  rule_id: string;
  versions: RuleVersion[];
}