/**
 * rx-policy-station · /v1/audit/*
 *
 * 审计 REST 端点（任务 13）：
 *   POST /v1/audit/verify-chain   校验整链 / 过滤子链
 *   POST /v1/audit/export-bundle  导出 JSON-LD 自检包（飞检 / 医保对账）
 *   POST /v1/audit/verify-bundle  校验一个外部提交的 JSON-LD bundle
 *   POST /v1/audit/export-pdf     生成 PDF 审计报告（含版本历史 / 签核人 / 触发统计）
 *
 * 错误：
 *   - 400 INVALID_BODY          body schema 校验失败
 *   - 400 INVALID_BUNDLE        verify-bundle 时 bundle 自身损坏
 *   - 500 INTERNAL              未捕获异常
 */
import { FastifyInstance } from 'fastify';
import { verifyChainFiltered, exportBundle, verifyBundle, exportPdf } from '../modules/audit';

function err(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.status(status).send({ error: { code, message, ...extra } });
}

const verifyChainBodySchema = {
  type: 'object',
  properties: {
    rule_id: { type: 'string' },
    version_hash: { type: 'string' },
    from_ts: { type: 'string' },
    to_ts: { type: 'string' },
  },
  additionalProperties: false,
} as const;

const exportBundleBodySchema = {
  type: 'object',
  properties: {
    from_ts: { type: 'string' },
    to_ts: { type: 'string' },
    rule_ids: { type: 'array', items: { type: 'string' } },
    version_hashes: { type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
} as const;

const exportPdfQuerySchema = {
  type: 'object',
  properties: {
    rule_id: { type: 'string' },
    from_ts: { type: 'string' },
    to_ts: { type: 'string' },
    generator: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export async function registerAuditRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // 1) POST /v1/audit/verify-chain
  // ============================================================
  app.post(
    '/v1/audit/verify-chain',
    {
      schema: {
        tags: ['audit'],
        summary: '校验整链 / 过滤子链（重算 prev_hash + HMAC 签名）',
        body: verifyChainBodySchema,
      },
    },
    async (req: any, reply) => {
      try {
        const result = await verifyChainFiltered({
          rule_id: req.body?.rule_id,
          version_hash: req.body?.version_hash,
          from_ts: req.body?.from_ts,
          to_ts: req.body?.to_ts,
        });
        return reply.send(result);
      } catch (e: any) {
        return err(reply, 500, 'INTERNAL', e?.message ?? 'verify-chain failed');
      }
    },
  );

  // ============================================================
  // 2) POST /v1/audit/export-bundle
  // ============================================================
  app.post(
    '/v1/audit/export-bundle',
    {
      schema: {
        tags: ['audit'],
        summary: '导出 JSON-LD 自检包（飞检 / 医保对账场景）',
        body: exportBundleBodySchema,
      },
    },
    async (req: any, reply) => {
      try {
        const bundle = await exportBundle({
          from_ts: req.body?.from_ts,
          to_ts: req.body?.to_ts,
          rule_ids: req.body?.rule_ids,
          version_hashes: req.body?.version_hashes,
        });
        return reply.send(bundle);
      } catch (e: any) {
        return err(reply, 500, 'INTERNAL', e?.message ?? 'export-bundle failed');
      }
    },
  );

  // ============================================================
  // 3) POST /v1/audit/verify-bundle
  // ============================================================
  app.post(
    '/v1/audit/verify-bundle',
    {
      schema: {
        tags: ['audit'],
        summary: '校验一个外部提交的 JSON-LD bundle 是否自洽',
        consumes: ['application/json'],
      },
    },
    async (req: any, reply) => {
      try {
        if (!req.body || typeof req.body !== 'object' || !('@graph' in req.body)) {
          return err(reply, 400, 'INVALID_BUNDLE', 'body must be a JSON-LD bundle with @graph');
        }
        const result = verifyBundle(req.body);
        return reply.status(result.ok ? 200 : 400).send(result);
      } catch (e: any) {
        return err(reply, 500, 'INTERNAL', e?.message ?? 'verify-bundle failed');
      }
    },
  );

  // ============================================================
  // 4) POST /v1/audit/export-pdf
  // ============================================================
  app.post(
    '/v1/audit/export-pdf',
    {
      schema: {
        tags: ['audit'],
        summary: '生成 PDF 审计报告（含版本历史 / 签核人 / 触发统计）',
        querystring: exportPdfQuerySchema,
      },
    },
    async (req: any, reply) => {
      try {
        const buf = await exportPdf({
          rule_id: req.query?.rule_id,
          from_ts: req.query?.from_ts,
          to_ts: req.query?.to_ts,
          generator: req.query?.generator,
        });
        reply.header('Content-Type', 'application/pdf');
        reply.header('Content-Disposition', 'attachment; filename="rxps-audit-report.pdf"');
        return reply.send(buf);
      } catch (e: any) {
        return err(reply, 500, 'INTERNAL', e?.message ?? 'export-pdf failed');
      }
    },
  );
}
