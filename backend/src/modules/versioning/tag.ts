/**
 * rx-policy-station · backend/modules/versioning/tag
 * 不可变命名标签：一旦创建指向某 version_hash，永不改 hash。
 *
 * 用途：标记发布版本（v1.0.0 / release-2026q3）；可被 audit / 飞检引用。
 * tag 与 branch 的核心差异：tag 不可前进、不可改；branch 可前进。
 */
import type { PoolClient } from 'pg';

export interface TagRow {
  id: string;
  rule_id: string;
  name: string;
  version_hash: string;
  is_immutable: boolean;
  created_by: string;
  created_at: string;
}

export interface CreateTagInput {
  rule_id: string;
  name: string;
  version_hash: string;
  created_by: string;
  /** 显式声明可改（默认 true：不可变） */
  is_immutable?: boolean;
}

/** 创建 tag。已存在同 name 时抛 TagExistsError */
export class TagExistsError extends Error {
  constructor(public rule_id: string, public name: string) {
    super(`tag already exists: rule_id=${rule_id} name=${name}`);
    this.name = 'TagExistsError';
  }
}

export async function createTag(
  client: PoolClient,
  input: CreateTagInput,
): Promise<TagRow> {
  if (!input.name || !input.name.trim()) {
    throw new Error('tag name is required');
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.name)) {
    throw new Error(
      'tag name must match /^[A-Za-z0-9._-]{1,64}$/ (alnum, dot, underscore, dash)',
    );
  }

  // 先查同 name（区分大小写）
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM rule_tag WHERE rule_id = $1 AND name = $2 LIMIT 1`,
    [input.rule_id, input.name],
  );
  if (existing.rows.length > 0) {
    throw new TagExistsError(input.rule_id, input.name);
  }

  const r = await client.query<TagRow>(
    `INSERT INTO rule_tag (rule_id, name, version_hash, is_immutable, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [input.rule_id, input.name, input.version_hash, input.is_immutable ?? true, input.created_by],
  );
  return r.rows[0]!;
}

export async function listTags(
  client: PoolClient,
  rule_id: string,
): Promise<TagRow[]> {
  const r = await client.query<TagRow>(
    `SELECT * FROM rule_tag WHERE rule_id = $1 ORDER BY created_at DESC`,
    [rule_id],
  );
  return r.rows;
}

export async function getTag(
  client: PoolClient,
  rule_id: string,
  name: string,
): Promise<TagRow | null> {
  const r = await client.query<TagRow>(
    `SELECT * FROM rule_tag WHERE rule_id = $1 AND name = $2 LIMIT 1`,
    [rule_id, name],
  );
  return r.rows[0] ?? null;
}
