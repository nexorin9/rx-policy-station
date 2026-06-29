/**
 * rx-policy-station · mock-adapter（FHIR MedicationRequest 子集 + 厂商专有协议 mock）
 * Phase 4 · Task 10：
 *   - FHIR:    POST /fhir/MedicationRequest   → FHIR OperationOutcome
 *   - 厂商:    POST /proprietary/order       → JSON 回执
 *   - 状态:    GET  /health                   → health probe
 *   - 指标:    GET  /metrics                  → 计数器 + 缓存状态
 *   - 缓存:    启动 + 30s 轮询 backend /v1/rules/active
 */

import 'dotenv/config';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { RulesetCache } from './cache';
import {
  createAdapterRegistry,
  buildEvalContext,
  evalRule,
  registerDefaultBuiltinFunctions,
  type EvalCandidate,
} from './eval';
import {
  decodeFhir,
  encodeFhirOutcome,
  preselect,
  rollupSeverity,
} from './fhir/adapter';
import {
  decodeProprietary,
  encodeProprietaryResponse,
} from './proprietary/adapter';
import * as metrics from './metrics';

const PORT = Number(process.env.ADAPTER_PORT ?? 4011);
const HOST = process.env.ADAPTER_HOST ?? '0.0.0.0';
const EXPECTED_TOKEN = process.env.ADAPTER_TOKEN ?? 'stub';
const BACKEND_BASE = process.env.BACKEND_BASE_URL ?? 'http://localhost:4010';

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
  });
  await app.register(cors, { origin: true });

  // 注册 FHIR 标准 content-type 解析器（与 application/json 共享 JSON 解析）
  app.addContentTypeParser(
    'application/fhir+json',
    { parseAs: 'string' },
    (_req, body, done) => {
      try {
        const text =
          typeof body === 'string'
            ? body
            : Buffer.isBuffer(body)
            ? body.toString('utf8')
            : '';
        const parsed = text.length === 0 ? null : JSON.parse(text);
        done(null, parsed);
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  // 轻量鉴权
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/health') || req.url === '/' || req.url.startsWith('/metrics')) return;
    const token = req.headers['x-adapter-token'];
    if (token !== EXPECTED_TOKEN) {
      reply.code(401).send({ error: 'unauthorized' });
    }
  });

  // 规则集缓存（启动即拉 + 30s 轮询）
  const cache = new RulesetCache({
    backendBase: BACKEND_BASE,
    adapterToken: EXPECTED_TOKEN,
  });

  // 评估器注册表
  const registry = createAdapterRegistry();
  registerDefaultBuiltinFunctions(registry);

  // 启动轮询；首次拉取失败时静默延后
  cache.start();
  // 把 fetch 成功/失败映射到 metrics
  const origFetch = cache.fetchOnce.bind(cache);
  cache.fetchOnce = async () => {
    try {
      const r = await origFetch();
      metrics.recordCacheFetch(true);
      return r;
    } catch (e) {
      metrics.recordCacheFetch(false);
      throw e;
    }
  };

  app.addHook('onClose', async () => {
    cache.stop();
  });

  // ============================================================
  // GET /health
  // ============================================================
  app.get('/health', async () => ({
    status: 'ok' as const,
    service: 'rxps-mock-adapter',
    ts: new Date().toISOString(),
    cache: cache.getStatus(),
  }));

  // ============================================================
  // GET /metrics
  // ============================================================
  app.get('/metrics', async () => metrics.getMetrics());

  // ============================================================
  // POST /fhir/MedicationRequest (FHIR R4 subset)
  // ============================================================
  app.post('/fhir/MedicationRequest', async (req, reply) => {
      const t0 = Date.now();
      metrics.recordRequest('fhir');
      try {
        const order = decodeFhir(req.body);
        const snap = cache.getSnapshot();
        if (!snap) {
          // 缓存未就绪 → 返回 503 + 触发一次立即拉取
          void cache.fetchOnce().catch(() => {
            /* 记录到 metrics */
          });
          return reply.code(503).send({
            resourceType: 'OperationOutcome',
            id: 'cache-cold',
            issue: [
              {
                severity: 'error',
                code: 'cache-cold',
                diagnostics: 'active ruleset not yet loaded; retry shortly',
              },
            ],
          });
        }
        const candidates = preselect(snap.rules, order);
        const ctx = buildEvalContext(order);
        const evalResults = candidates.map((c) => evalRule(c, ctx, registry));
        const hits = evalResults.filter((r) => r.hit);
        const verdict = rollupSeverity(hits);
        metrics.recordRuleHits(hits.length);
        metrics.recordVerdict(verdict);
        const prescriptionId = `${order.patient_hash}-${order.drug_code}-${t0}`;
        const outcome = encodeFhirOutcome(prescriptionId, hits, verdict);
        reply.header('Content-Type', 'application/fhir+json');
        return outcome;
      } catch (e) {
        metrics.recordEvalError();
        req.log.error({ err: e }, 'FHIR evaluate error');
        return reply.code(400).send({
          resourceType: 'OperationOutcome',
          id: 'bad-request',
          issue: [
            {
              severity: 'error',
              code: 'invalid',
              diagnostics: (e as Error).message,
            },
          ],
        });
      }
    },
  );

  // ============================================================
  // POST /proprietary/order (Vendor proprietary mock)
  // ============================================================
  app.post('/proprietary/order', async (req, reply) => {
      const t0 = Date.now();
      metrics.recordRequest('proprietary');
      try {
        const order = decodeProprietary(req.body);
        const snap = cache.getSnapshot();
        if (!snap) {
          void cache.fetchOnce().catch(() => {
            /* 记录到 metrics */
          });
          return reply.code(503).send({
            accepted: false,
            prescription_id: 'cache-cold',
            verdict: 'block',
            hits: [],
            reason: 'active ruleset not yet loaded',
            ts: new Date().toISOString(),
            elapsed_ms: Date.now() - t0,
          });
        }
        const candidates = preselect(snap.rules, order);
        const ctx = buildEvalContext(order);
        const evalResults = candidates.map((c) => evalRule(c, ctx, registry));
        const hits = evalResults.filter((r) => r.hit);
        const verdict = rollupSeverity(hits);
        metrics.recordRuleHits(hits.length);
        metrics.recordVerdict(verdict);
        const prescriptionId = `${order.patient_hash}-${order.drug_code}-${t0}`;
        const overallReason =
          verdict === 'pass'
            ? undefined
            : hits[0]?.reason ?? `${hits.length} rule(s) hit; verdict=${verdict}`;
        const resp = encodeProprietaryResponse(
          prescriptionId,
          hits,
          verdict,
          overallReason,
          Date.now() - t0,
        );
        return resp;
      } catch (e) {
        metrics.recordEvalError();
        req.log.error({ err: e }, 'proprietary evaluate error');
        return reply.code(400).send({
          accepted: false,
          prescription_id: 'bad-request',
          verdict: 'block',
          hits: [],
          reason: (e as Error).message,
          ts: new Date().toISOString(),
          elapsed_ms: Date.now() - t0,
        });
      }
    },
  );

  return app;
}

async function main() {
  const app = await buildServer();
  try {
    await app.listen({ port: PORT, host: HOST });
    app.log.info(`rx-policy-station mock-adapter listening on http://${HOST}:${PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}