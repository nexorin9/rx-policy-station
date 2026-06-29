/**
 * rx-policy-station · /v1/knowledge/*
 *
 * 外部知识库 REST 端点（任务 16）：
 *   GET  /v1/knowledge/sources                列出已注册 source
 *   GET  /v1/knowledge/drug?source=...&code=...  查某 source 下某 drug_code 的元数据
 *   GET  /v1/knowledge/drugs?source=...       列出某 source 全部 DrugMeta
 *   GET  /v1/knowledge/compat?source=...&a=...&b=...  查某 source 下的配伍条目
 *
 * 错误：
 *   - 400 KNOWN_SOURCE_NOT_REGISTERED   source 不在白名单
 *   - 400 KNOWN_SOURCE_PAYLOAD_INVALID  入参校验失败
 *   - 404 KNOWN_SOURCE_DRUG_NOT_FOUND   找不到该 drug_code
 *   - 404 KNOWN_SOURCE_COMPAT_NOT_FOUND 找不到该配伍条目
 *   - 404 KNOWN_SOURCE_NOT_FOUND        sample.json 物理缺失
 *   - 500 KNOWN_SOURCE_INTERNAL         未捕获异常
 */
import { FastifyInstance } from 'fastify';
import {
  fetchDrugMeta,
  fetchCompat,
  listAllDrugs,
  listAllCompat,
  listSources,
  isKnownSource,
  KnowledgeError,
} from '../modules/knowledge';

function err(
  reply: any,
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
) {
  return reply.status(status).send({ error: { code, message, ...extra } });
}

/** 把 KnowledgeError 映射为 HTTP 响应 */
function handleKnowledgeError(reply: any, e: unknown) {
  if (e instanceof KnowledgeError) {
    const status =
      e.code === 'KNOWN_SOURCE_NOT_REGISTERED' || e.code === 'KNOWN_SOURCE_PAYLOAD_INVALID'
        ? 400
        : e.code === 'KNOWN_SOURCE_DRUG_NOT_FOUND' || e.code === 'KNOWN_SOURCE_COMPAT_NOT_FOUND' || e.code === 'KNOWN_SOURCE_NOT_FOUND'
        ? 404
        : 500;
    return err(reply, status, e.code, e.message, {
      ...(e.source ? { source: e.source } : {}),
      ...(e.detail ? { detail: e.detail } : {}),
    });
  }
  return err(reply, 500, 'KNOWN_SOURCE_INTERNAL', (e as any)?.message ?? 'unknown error');
}

const sourceQuerySchema = {
  type: 'object',
  required: ['source'],
  properties: {
    source: { type: 'string' },
  },
  additionalProperties: false,
} as const;

const drugQuerySchema = {
  type: 'object',
  required: ['source', 'code'],
  properties: {
    source: { type: 'string' },
    code: { type: 'string' },
  },
  additionalProperties: false,
} as const;

const compatQuerySchema = {
  type: 'object',
  required: ['source', 'a', 'b'],
  properties: {
    source: { type: 'string' },
    a: { type: 'string' },
    b: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export async function registerKnowledgeRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // 1) GET /v1/knowledge/sources
  // ============================================================
  app.get(
    '/v1/knowledge/sources',
    {
      schema: {
        tags: ['knowledge'],
        summary: '列出已注册的外部知识库源（meikang / datong / winning / national）',
      },
    },
    async (_req, reply) => {
      const items = listSources().map((s) => ({
        id: s.id,
        vendor: s.vendor,
        label: s.label,
        dataPath: s.dataPath,
      }));
      return reply.send({ sources: items, count: items.length });
    },
  );

  // ============================================================
  // 2) GET /v1/knowledge/drug
  // ============================================================
  app.get(
    '/v1/knowledge/drug',
    {
      schema: {
        tags: ['knowledge'],
        summary: '查某 source 下某 drug_code 的元数据',
        querystring: drugQuerySchema,
      },
    },
    async (req: any, reply) => {
      const { source, code } = req.query ?? {};
      if (!isKnownSource(source)) {
        return err(reply, 400, 'KNOWN_SOURCE_NOT_REGISTERED', `unsupported source: ${source}`, {
          supported: listSources().map((s) => s.id),
        });
      }
      try {
        const meta = await fetchDrugMeta(source, code);
        if (!meta) {
          return err(reply, 404, 'KNOWN_SOURCE_DRUG_NOT_FOUND', `drug not found: ${code}`, {
            source,
            drug_code: code,
          });
        }
        return reply.send({ source, drug: meta });
      } catch (e) {
        return handleKnowledgeError(reply, e);
      }
    },
  );

  // ============================================================
  // 3) GET /v1/knowledge/drugs（按 source 列全部）
  // ============================================================
  app.get(
    '/v1/knowledge/drugs',
    {
      schema: {
        tags: ['knowledge'],
        summary: '列出某 source 全部 DrugMeta（用于规则预审 / 配置台）',
        querystring: sourceQuerySchema,
      },
    },
    async (req: any, reply) => {
      const { source } = req.query ?? {};
      if (!isKnownSource(source)) {
        return err(reply, 400, 'KNOWN_SOURCE_NOT_REGISTERED', `unsupported source: ${source}`, {
          supported: listSources().map((s) => s.id),
        });
      }
      try {
        const drugs = await listAllDrugs(source);
        return reply.send({ source, drugs, count: drugs.length });
      } catch (e) {
        return handleKnowledgeError(reply, e);
      }
    },
  );

  // ============================================================
  // 4) GET /v1/knowledge/compat
  // ============================================================
  app.get(
    '/v1/knowledge/compat',
    {
      schema: {
        tags: ['knowledge'],
        summary: '查某 source 下 (a, b) 之间的配伍 / 相互作用条目（对称匹配）',
        querystring: compatQuerySchema,
      },
    },
    async (req: any, reply) => {
      const { source, a, b } = req.query ?? {};
      if (!isKnownSource(source)) {
        return err(reply, 400, 'KNOWN_SOURCE_NOT_REGISTERED', `unsupported source: ${source}`, {
          supported: listSources().map((s) => s.id),
        });
      }
      try {
        const entries = await fetchCompat(source, a, b);
        if (!entries.length) {
          return err(reply, 404, 'KNOWN_SOURCE_COMPAT_NOT_FOUND', `no compat entries for ${a} ↔ ${b}`, {
            source,
            code_a: a,
            code_b: b,
          });
        }
        return reply.send({ source, a, b, entries, count: entries.length });
      } catch (e) {
        return handleKnowledgeError(reply, e);
      }
    },
  );

  // ============================================================
  // 5) GET /v1/knowledge/compat/all（debug / 配置台使用）
  // ============================================================
  app.get(
    '/v1/knowledge/compat/all',
    {
      schema: {
        tags: ['knowledge'],
        summary: '列出某 source 全部 compat 条目（debug / 配置台使用）',
        querystring: sourceQuerySchema,
      },
    },
    async (req: any, reply) => {
      const { source } = req.query ?? {};
      if (!isKnownSource(source)) {
        return err(reply, 400, 'KNOWN_SOURCE_NOT_REGISTERED', `unsupported source: ${source}`, {
          supported: listSources().map((s) => s.id),
        });
      }
      try {
        const entries = await listAllCompat(source);
        return reply.send({ source, entries, count: entries.length });
      } catch (e) {
        return handleKnowledgeError(reply, e);
      }
    },
  );
}
