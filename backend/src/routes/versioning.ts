/**
 * rx-policy-station · /v1/versioning/*
 *
 * Git-like 版本化 REST 端点（任务 5）：
 *   POST   /v1/versioning/branch            创建分支
 *   GET    /v1/versioning/branch            列出分支 (?rule_id=...)
 *   GET    /v1/versioning/branch/:name      读取分支 head
 *   DELETE /v1/versioning/branch/:name      删除分支
 *   POST   /v1/versioning/branch/:name/advance  推进 head
 *
 *   POST   /v1/versioning/tag              创建不可变 tag
 *   GET    /v1/versioning/tag              列出 tag (?rule_id=...)
 *   GET    /v1/versioning/tag/:name        读取 tag
 *
 *   POST   /v1/versioning/diff             { a_hash, b_hash } → 字段级 diff
 *
 *   POST   /v1/versioning/merge            { rule_id, a_hash, b_hash, author, message? }
 *   POST   /v1/versioning/rollback         { rule_id, target_hash, actor, message? }
 */
import { FastifyInstance } from 'fastify';
import { getPool, tx, withClient } from '../modules/storage/db';
import { getVersion } from '../modules/storage/versioning';
import {
  createBranch,
  listBranches,
  getBranchHead,
  advanceBranch,
  deleteBranch,
} from '../modules/versioning/branch';
import {
  createTag,
  listTags,
  getTag,
  TagExistsError,
} from '../modules/versioning/tag';
import { deepDiff } from '../modules/versioning/diff';
import {
  mergeVersions,
  threeWayMergeVersions,
  NoCommonAncestorError,
} from '../modules/versioning/merge';
import { rollbackTo, getOperationalActive } from '../modules/versioning/rollback';

// 通用 error envelope
function err(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.status(status).send({ error: { code, message, ...extra } });
}

export async function registerVersioningRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // Branch
  // ============================================================
  app.post(
    '/v1/versioning/branch',
    {
      schema: {
        tags: ['versioning'],
        summary: '创建分支（指向某 version_hash）',
        body: {
          type: 'object',
          required: ['rule_id', 'name', 'version_hash', 'created_by'],
          properties: {
            rule_id: { type: 'string' },
            name: { type: 'string' },
            version_hash: { type: 'string' },
            created_by: { type: 'string' },
            force: { type: 'boolean', default: false },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        rule_id: string;
        name: string;
        version_hash: string;
        created_by: string;
        force?: boolean;
      };
      try {
        const row = await tx((c) => createBranch(c, body));
        return reply.status(201).send({ branch: row });
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (msg.includes('duplicate key') || msg.includes('uq_rule_branch_rule_name')) {
          return err(reply, 409, 'BRANCH_EXISTS', 'branch with that name already exists', {
            rule_id: body.rule_id,
            name: body.name,
          });
        }
        if (msg.includes('branch name')) {
          return err(reply, 400, 'INVALID_BRANCH_NAME', msg);
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  app.get(
    '/v1/versioning/branch',
    {
      schema: {
        tags: ['versioning'],
        summary: '列出某 rule 的所有分支',
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req) => {
      const { rule_id } = req.query as { rule_id: string };
      const branches = await withClient((c) => listBranches(c, rule_id));
      return { branches };
    },
  );

  app.get(
    '/v1/versioning/branch/:name',
    {
      schema: {
        tags: ['versioning'],
        summary: '读取某分支 head',
        params: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params as { name: string };
      const { rule_id } = req.query as { rule_id: string };
      const row = await withClient((c) => getBranchHead(c, rule_id, name));
      if (!row) return err(reply, 404, 'BRANCH_NOT_FOUND', `branch not found: ${name}`);
      return { branch: row };
    },
  );

  app.delete(
    '/v1/versioning/branch/:name',
    {
      schema: {
        tags: ['versioning'],
        summary: '删除分支（仅删指针，不影响 rule_version）',
        params: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params as { name: string };
      const { rule_id } = req.query as { rule_id: string };
      const ok = await withClient((c) => deleteBranch(c, rule_id, name));
      if (!ok) return err(reply, 404, 'BRANCH_NOT_FOUND', `branch not found: ${name}`);
      return { deleted: true, rule_id, name };
    },
  );

  app.post(
    '/v1/versioning/branch/:name/advance',
    {
      schema: {
        tags: ['versioning'],
        summary: '把分支 head 推进到新 version_hash',
        params: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['rule_id', 'version_hash'],
          properties: {
            rule_id: { type: 'string' },
            version_hash: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params as { name: string };
      const body = req.body as { rule_id: string; version_hash: string };
      const row = await withClient((c) => advanceBranch(c, body.rule_id, name, body.version_hash));
      if (!row) return err(reply, 404, 'BRANCH_NOT_FOUND', `branch not found: ${name}`);
      return { branch: row };
    },
  );

  // ============================================================
  // Tag
  // ============================================================
  app.post(
    '/v1/versioning/tag',
    {
      schema: {
        tags: ['versioning'],
        summary: '创建不可变 tag（指向某 version_hash）',
        body: {
          type: 'object',
          required: ['rule_id', 'name', 'version_hash', 'created_by'],
          properties: {
            rule_id: { type: 'string' },
            name: { type: 'string' },
            version_hash: { type: 'string' },
            created_by: { type: 'string' },
            is_immutable: { type: 'boolean', default: true },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        rule_id: string;
        name: string;
        version_hash: string;
        created_by: string;
        is_immutable?: boolean;
      };
      try {
        const row = await tx((c) => createTag(c, body));
        return reply.status(201).send({ tag: row });
      } catch (e: any) {
        if (e instanceof TagExistsError) {
          return err(reply, 409, 'TAG_EXISTS', e.message, { rule_id: body.rule_id, name: body.name });
        }
        const msg = e?.message ?? String(e);
        if (msg.includes('duplicate key') || msg.includes('uq_rule_tag_rule_name')) {
          return err(reply, 409, 'TAG_EXISTS', 'tag with that name already exists');
        }
        if (msg.includes('tag name')) {
          return err(reply, 400, 'INVALID_TAG_NAME', msg);
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  app.get(
    '/v1/versioning/tag',
    {
      schema: {
        tags: ['versioning'],
        summary: '列出某 rule 的所有 tag',
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req) => {
      const { rule_id } = req.query as { rule_id: string };
      const tags = await withClient((c) => listTags(c, rule_id));
      return { tags };
    },
  );

  app.get(
    '/v1/versioning/tag/:name',
    {
      schema: {
        tags: ['versioning'],
        summary: '读取某 tag',
        params: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      const { name } = req.params as { name: string };
      const { rule_id } = req.query as { rule_id: string };
      const row = await withClient((c) => getTag(c, rule_id, name));
      if (!row) return err(reply, 404, 'TAG_NOT_FOUND', `tag not found: ${name}`);
      return { tag: row };
    },
  );

  // ============================================================
  // Diff
  // ============================================================
  app.post(
    '/v1/versioning/diff',
    {
      schema: {
        tags: ['versioning'],
        summary: '字段级 deep diff（两个 version_hash 之间）',
        body: {
          type: 'object',
          required: ['a_hash', 'b_hash'],
          properties: {
            a_hash: { type: 'string' },
            b_hash: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const { a_hash, b_hash } = req.body as { a_hash: string; b_hash: string };
      const [aRow, bRow] = await withClient((c) =>
        Promise.all([getVersion(c, a_hash), getVersion(c, b_hash)]),
      );
      if (!aRow) return err(reply, 404, 'VERSION_NOT_FOUND', `a_hash not found: ${a_hash}`);
      if (!bRow) return err(reply, 404, 'VERSION_NOT_FOUND', `b_hash not found: ${b_hash}`);
      const diff = deepDiff(
        aRow.body as Record<string, unknown>,
        bRow.body as Record<string, unknown>,
      );
      return {
        a: { version_hash: aRow.version_hash, rule_id: aRow.rule_id, state: aRow.state, author: aRow.author, created_at: aRow.created_at, message: aRow.message },
        b: { version_hash: bRow.version_hash, rule_id: bRow.rule_id, state: bRow.state, author: bRow.author, created_at: bRow.created_at, message: bRow.message },
        diff,
      };
    },
  );

  // ============================================================
  // Merge（task 5 2-way + task 25 3-way）
  // ============================================================
  app.post(
    '/v1/versioning/merge',
    {
      schema: {
        tags: ['versioning'],
        summary: '合并两个 version（strategy: 2way | 3way，默认 2way；冲突时返回 conflicts[]）',
        body: {
          type: 'object',
          required: ['rule_id', 'a_hash', 'b_hash', 'author'],
          properties: {
            rule_id: { type: 'string' },
            a_hash: { type: 'string' },
            b_hash: { type: 'string' },
            author: { type: 'string' },
            message: { type: 'string' },
            strategy: {
              type: 'string',
              enum: ['2way', '3way'],
              default: '2way',
              description: '2way = 字段级 union（task 5）；3way = 自动找共同祖先 + 3-way 合并（task 25）',
            },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        rule_id: string;
        a_hash: string;
        b_hash: string;
        author: string;
        message?: string;
        strategy?: '2way' | '3way';
      };
      const strategy = body.strategy ?? '2way';
      try {
        if (strategy === '3way') {
          const result = await tx((c) =>
            threeWayMergeVersions(c, {
              rule_id: body.rule_id,
              a_hash: body.a_hash,
              b_hash: body.b_hash,
              author: body.author,
              message: body.message,
            }),
          );
          if (!result.ok) {
            return reply.status(409).send({
              error: {
                code: 'MERGE_CONFLICT',
                message: '3way merge has conflicts; resolve manually',
                conflicts: result.conflicts,
                rule_id: result.rule_id,
                a_hash: result.a_hash,
                b_hash: result.b_hash,
                ancestor_hash: result.ancestor_hash,
                strategy: '3way',
              },
            });
          }
          return reply.status(201).send({
            merge: {
              rule_id: result.rule_id,
              a_hash: result.a_hash,
              b_hash: result.b_hash,
              ancestor_hash: result.ancestor_hash,
              merged_version_hash: result.merged_version_hash,
              merged_body: result.merged_body,
              audit_event_id: result.audit_event_id,
              strategy: '3way',
            },
          });
        }

        // strategy === '2way'（默认 / 兼容旧行为）
        const result = await tx((c) => mergeVersions(c, body));
        if (!result.ok) {
          return reply.status(409).send({
            error: {
              code: 'MERGE_CONFLICT',
              message: 'merge has conflicts; resolve manually',
              conflicts: result.conflicts,
              rule_id: result.rule_id,
              a_hash: result.a_hash,
              b_hash: result.b_hash,
              strategy: '2way',
            },
          });
        }
        return reply.status(201).send({
          merge: {
            rule_id: result.rule_id,
            a_hash: result.a_hash,
            b_hash: result.b_hash,
            merged_version_hash: result.merged_version_hash,
            merged_body: result.merged_body,
            audit_event_id: result.audit_event_id,
            strategy: '2way',
          },
        });
      } catch (e: any) {
        if (e instanceof NoCommonAncestorError) {
          return err(reply, 400, 'NO_COMMON_ANCESTOR', e.message, {
            a_hash: body.a_hash,
            b_hash: body.b_hash,
          });
        }
        const msg = e?.message ?? String(e);
        if (msg.includes('not found')) {
          return err(reply, 404, 'VERSION_NOT_FOUND', msg);
        }
        if (msg.includes('same rule_id')) {
          return err(reply, 400, 'CROSS_RULE_MERGE', msg);
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  // ============================================================
  // Rollback
  // ============================================================
  app.post(
    '/v1/versioning/rollback',
    {
      schema: {
        tags: ['versioning'],
        summary: '一键回滚：基于某历史 version 创建新 active version',
        body: {
          type: 'object',
          required: ['rule_id', 'target_hash', 'actor'],
          properties: {
            rule_id: { type: 'string' },
            target_hash: { type: 'string' },
            actor: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        rule_id: string;
        target_hash: string;
        actor: string;
        message?: string;
      };
      try {
        const result = await tx((c) => rollbackTo(c, body));
        return reply.status(201).send({ rollback: result });
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (msg.includes('not found') || msg.includes('belongs to rule_id')) {
          return err(reply, 404, 'VERSION_NOT_FOUND', msg);
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  // ============================================================
  // Active pointer（运行态 active 查询，给前端 / 适配器用）
  // ============================================================
  app.get(
    '/v1/versioning/active',
    {
      schema: {
        tags: ['versioning'],
        summary: '读取某 rule 的运行态 active version_hash',
        querystring: {
          type: 'object',
          required: ['rule_id'],
          properties: { rule_id: { type: 'string' } },
        },
      },
    },
    async (req) => {
      const { rule_id } = req.query as { rule_id: string };
      const active = await withClient((c) => getOperationalActive(c, rule_id));
      return { active };
    },
  );
}
