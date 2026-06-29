/**
 * rx-policy-station · backend/modules/versioning/branch
 * 命名分支：指向某 version_hash；head 可前进（更新），不可删除历史规则版本。
 *
 * 与 Git 区别：
 *   - 没有 working tree / staging area —— 直接在 rule_version 上指针化
 *   - 分支名在同一 rule_id 内唯一（不同规则可重名）
 *   - 删除分支仅删指针，不删任何 rule_version
 */
import type { PoolClient } from 'pg';

export interface BranchRow {
  id: string;
  rule_id: string;
  name: string;
  version_hash: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface CreateBranchInput {
  rule_id: string;
  name: string;
  version_hash: string;
  created_by: string;
  /** 强制覆盖（默认 false；true 时同名校验改为「更新 version_hash」） */
  force?: boolean;
}

/** 创建或强制重置分支（指向某 version_hash） */
export async function createBranch(
  client: PoolClient,
  input: CreateBranchInput,
): Promise<BranchRow> {
  if (!input.name || !input.name.trim()) {
    throw new Error('branch name is required');
  }
  if (!/^[A-Za-z0-9._/-]{1,64}$/.test(input.name)) {
    throw new Error(
      'branch name must match /^[A-Za-z0-9._/-]{1,64}$/ (alnum, dot, underscore, dash, slash)',
    );
  }

  if (input.force) {
    // upsert 语义
    const r = await client.query<BranchRow>(
      `INSERT INTO rule_branch (rule_id, name, version_hash, created_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (rule_id, name)
       DO UPDATE SET version_hash = EXCLUDED.version_hash, updated_at = NOW()
       RETURNING *`,
      [input.rule_id, input.name, input.version_hash, input.created_by],
    );
    return r.rows[0]!;
  }

  const r = await client.query<BranchRow>(
    `INSERT INTO rule_branch (rule_id, name, version_hash, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [input.rule_id, input.name, input.version_hash, input.created_by],
  );
  return r.rows[0]!;
}

/** 列出某 rule 的所有分支 */
export async function listBranches(
  client: PoolClient,
  rule_id: string,
): Promise<BranchRow[]> {
  const r = await client.query<BranchRow>(
    `SELECT * FROM rule_branch WHERE rule_id = $1 ORDER BY name ASC`,
    [rule_id],
  );
  return r.rows;
}

/** 读取某分支当前 head */
export async function getBranchHead(
  client: PoolClient,
  rule_id: string,
  name: string,
): Promise<BranchRow | null> {
  const r = await client.query<BranchRow>(
    `SELECT * FROM rule_branch WHERE rule_id = $1 AND name = $2 LIMIT 1`,
    [rule_id, name],
  );
  return r.rows[0] ?? null;
}

/** 把分支 head 推进到新版本（用于「在某分支上提交」） */
export async function advanceBranch(
  client: PoolClient,
  rule_id: string,
  name: string,
  new_version_hash: string,
): Promise<BranchRow | null> {
  const r = await client.query<BranchRow>(
    `UPDATE rule_branch
       SET version_hash = $3, updated_at = NOW()
       WHERE rule_id = $1 AND name = $2
       RETURNING *`,
    [rule_id, name, new_version_hash],
  );
  return r.rows[0] ?? null;
}

/** 删除分支（仅删指针，不影响任何 rule_version） */
export async function deleteBranch(
  client: PoolClient,
  rule_id: string,
  name: string,
): Promise<boolean> {
  const r: any = await client.query(
    `DELETE FROM rule_branch WHERE rule_id = $1 AND name = $2`,
    [rule_id, name],
  );
  // pg 用 rowCount；PGlite 用 affectedRows；同时支持
  const count = Number(r.rowCount ?? r.affectedRows ?? 0);
  return count > 0;
}
