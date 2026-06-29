/**
 * rx-policy-station · mock-adapter/src/proprietary · 厂商专有协议独立服务
 *
 * Task 28：把「厂商专有协议适配器」抽成可独立部署的进程（端口 4012）。
 * 与 mock-adapter 主服务（4011：FHIR + proprietary 共存）形成对照：
 *   - 4011 演示「单进程多协议并存」
 *   - 4012 演示「单协议独立部署」
 *
 * 二者共享同一套 @rxps/shared 评估器与 backend API（/v1/rules/active），
 * 但各自维护独立 RulesetCache + 计数器；便于真实 HIS 厂商在客户机房
 * 只部署自有协议适配器，不强制捆绑 FHIR。
 *
 * 端点：
 *   POST /proprietary/order   评估一条医嘱，返回 JSON 回执
 *   GET  /health              健康探针（含缓存状态）
 *   GET  /metrics             进程级计数器
 *
 * 设计要点：
 *   - 启动时拉 + 30s 轮询 backend /v1/rules/active（与 4011 同样的缓存策略）
 *   - 轻量鉴权：X-Adapter-Token（与 4011 共享 ADAPTER_TOKEN）
 *   - cache-cold → 503（触发一次立即拉取）
 *   - 解析失败 → 400
 *   - 求值成功 → 200
 */

import 'dotenv/config';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { RulesetCache } from '../cache';
import {
  createAdapterRegistry,
  buildEvalContext,
  evalRule,
  registerDefaultBuiltinFunctions,
} from '../eval';
import { preselect } from '../fhir/adapter';
import {
  decodeProprietary,
  encodeProprietaryResponse,
} from './adapter';
import * as metrics from '../metrics';

const PORT = Number(process.env.PROPRIETARY_PORT ?? 4012);
const HOST = process.env.ADAPTER_HOST ?? '0.0.0.0';
const EXPECTED_TOKEN = process.env.ADAPTER_TOKEN ?? 'stub';
const BACKEND_BASE = process.env.BACKEND_BASE_URL ?? 'http://localhost:4010';

export async function buildProprietaryServer(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
  });
  await app.register(cors, { origin: true });

  // 轻量鉴权（与 4011 主服务同一契约）
  app.addHook('onRequest', async (req, reply) => {
    if (
      req.url.startsWith('/health') ||
      req.url === '/' ||
      req.url.startsWith('/metrics')
    ) {
      return;
    }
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
  cache.start();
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

  // 评估器注册表
  const registry = createAdapterRegistry();
  registerDefaultBuiltinFunctions(registry);

  // ============================================================
  // GET /health
  // ============================================================
  app.get('/health', async () => ({
    status: 'ok' as const,
    service: 'rxps-proprietary-adapter',
    protocol: 'proprietary' as const,
    port: PORT,
    ts: new Date().toISOString(),
    cache: cache.getStatus(),
  }));

  // ============================================================
  // GET /metrics
  // ============================================================
  app.get('/metrics', async () => metrics.getMetrics());

  // ============================================================
  // POST /proprietary/order
  // ============================================================
  app.post('/proprietary/order', async (req, reply) => {
    const t0 = Date.now();
    metrics.recordRequest('proprietary');
    try {
      const order = decodeProprietary(req.body);
      const snap = cache.getSnapshot();
      if (!snap) {
        // 缓存未就绪 → 返回 503 + 触发一次立即拉取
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
      const verdict = rollupVerdict(hits);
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
  });

  return app;
}

/** 命中规则严重度收敛：block > warn > info > pass */
function rollupVerdict(
  hits: Array<{ severity: 'block' | 'warn' | 'info' | 'pass' }>,
): 'block' | 'warn' | 'info' | 'pass' {
  if (hits.some((h) => h.severity === 'block')) return 'block';
  if (hits.some((h) => h.severity === 'warn')) return 'warn';
  if (hits.some((h) => h.severity === 'info')) return 'info';
  return 'pass';
}

async function main() {
  const app = await buildProprietaryServer();
  try {
    await app.listen({ port: PORT, host: HOST });
    app.log.info(
      `rx-policy-station proprietary adapter listening on http://${HOST}:${PORT}`,
    );
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
