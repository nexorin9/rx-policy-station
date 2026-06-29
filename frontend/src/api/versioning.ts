/**
 * Versioning API — wraps /v1/versioning/* endpoints.
 *
 * Backend contract (see backend/src/modules/versioning/*):
 *   GET  /v1/versioning/versions?rule_id=...
 *   GET  /v1/versioning/versions/:hash
 *   POST /v1/versioning/diff       { a_hash, b_hash } → VersionDiff
 *   POST /v1/versioning/rollback   { rule_id, target_hash } → RollbackResult
 *   POST /v1/versioning/branch     { rule_id, name, head_hash }
 *   POST /v1/versioning/tag        { rule_id, name, hash }
 *
 * The frontend degrades gracefully when the backend is offline: it returns
 * stub data so the editor + version tree remain demonstrable.
 */

import { apiRequest, ApiError } from './client';
import {
  ListVersionsResponse,
  RollbackResult,
  RuleVersion,
  VersionDiff,
} from '../types/versioning';

export async function listVersions(ruleId: string): Promise<ListVersionsResponse> {
  return apiRequest<ListVersionsResponse>('/versioning/versions', {
    query: { rule_id: ruleId },
  });
}

export async function getVersion(hash: string): Promise<RuleVersion> {
  return apiRequest<RuleVersion>(`/versioning/versions/${encodeURIComponent(hash)}`);
}

export async function diffVersions(aHash: string, bHash: string): Promise<VersionDiff> {
  return apiRequest<VersionDiff>('/versioning/diff', {
    method: 'POST',
    body: { a_hash: aHash, b_hash: bHash },
  });
}

export async function rollbackTo(
  ruleId: string,
  targetHash: string,
): Promise<RollbackResult> {
  return apiRequest<RollbackResult>('/versioning/rollback', {
    method: 'POST',
    body: { rule_id: ruleId, target_hash: targetHash },
  });
}

/**
 * Fallback chain of synthetic versions when the backend is unreachable.
 * Returns a small parent-pointer linked list so the version tree UI is
 * demonstrable without a live backend. The v3 entry is a 2-way merge
 * (parent_hashes.length === 2) so the MergeBadge UI is exercisable too.
 */
export function stubVersionsFor(ruleId: string): ListVersionsResponse {
  const baseTs = Date.parse('2026-05-01T08:00:00Z');
  const v1 = {
    version_hash: `${ruleId.slice(0, 4)}-0001-aaaa-bbbb-000000000001`,
    rule_id: ruleId,
    state: 'retired' as const,
    parent_hashes: [],
    author: 'pharm-001',
    reviewer: 'pharm-chief',
    message: '初次创建规则',
    content_address: `${ruleId.slice(0, 4)}-0001-aaaa-bbbb-000000000001`,
    created_at: new Date(baseTs).toISOString(),
  };
  const v2a = {
    version_hash: `${ruleId.slice(0, 4)}-0002-cccc-dddd-000000000002`,
    rule_id: ruleId,
    state: 'retired' as const,
    parent_hashes: [v1.version_hash],
    author: 'pharm-001',
    reviewer: 'pharm-chief',
    message: '分支 A：上调剂量上限 2g → 2.5g（肾功分期改 A）',
    content_address: `${ruleId.slice(0, 4)}-0002-cccc-dddd-000000000002`,
    created_at: new Date(baseTs + 86400_000).toISOString(),
  };
  const v2b = {
    version_hash: `${ruleId.slice(0, 4)}-0002-cccc-dddd-00000000000B`,
    rule_id: ruleId,
    state: 'retired' as const,
    parent_hashes: [v1.version_hash],
    author: 'pharm-002',
    reviewer: 'pharm-chief',
    message: '分支 B：医保限用提示文案更新',
    content_address: `${ruleId.slice(0, 4)}-0002-cccc-dddd-00000000000B`,
    created_at: new Date(baseTs + 2 * 86400_000).toISOString(),
  };
  const v3 = {
    version_hash: `${ruleId.slice(0, 4)}-0003-eeee-ffff-000000000003`,
    rule_id: ruleId,
    state: 'active' as const,
    parent_hashes: [v2a.version_hash, v2b.version_hash],
    is_merge: true,
    merge_source_branch: 'hotfix',
    merge_conflicts: 0,
    author: 'pharm-002',
    reviewer: 'pharm-chief',
    message: '合并分支 A/B：上线版本',
    content_address: `${ruleId.slice(0, 4)}-0003-eeee-ffff-000000000003`,
    created_at: new Date(baseTs + 3 * 86400_000).toISOString(),
  };
  return { rule_id: ruleId, versions: [v1, v2a, v2b, v3] };
}

/**
 * Fallback synthetic diff for two stub version hashes.
 * Used only when /v1/versioning/diff is unreachable.
 */
export function stubDiff(): VersionDiff {
  return {
    added: ['when.op: cat', 'then.message_template'],
    removed: ['target_departments[2]'],
    changed: [
      { path: 'severity', before: 'warn', after: 'block' },
      { path: 'effective_from', before: '2026-01-01', after: '2026-02-01' },
    ],
  };
}

/**
 * Fallback for rollback when backend is unreachable.
 */
export async function safeListVersions(
  ruleId: string,
): Promise<{ versions: RuleVersion[]; degraded: boolean }> {
  try {
    const resp = await listVersions(ruleId);
    return { versions: resp.versions, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { versions: stubVersionsFor(ruleId).versions, degraded: true };
    }
    throw err;
  }
}

export async function safeDiff(
  aHash: string,
  bHash: string,
): Promise<{ diff: VersionDiff; degraded: boolean }> {
  try {
    const diff = await diffVersions(aHash, bHash);
    return { diff, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { diff: stubDiff(), degraded: true };
    }
    throw err;
  }
}

export async function safeRollback(
  ruleId: string,
  targetHash: string,
): Promise<{ result: RollbackResult; degraded: boolean }> {
  try {
    const result = await rollbackTo(ruleId, targetHash);
    return { result, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return {
        result: {
          new_version_hash: `${targetHash.slice(0, 8)}-rb-000000000099`,
          retired_version_hash: null,
          rule_id: ruleId,
          audit_event_id: `${targetHash.slice(0, 8)}-audit-000099`,
        },
        degraded: true,
      };
    }
    throw err;
  }
}