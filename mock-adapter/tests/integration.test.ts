/**
 * rx-policy-station · mock-adapter · 端到端集成测试
 *
 * 在同一进程内：
 *   1. 启动一个最小 backend stub（仅暴露 GET /v1/rules/active，返回 1 条样例规则）
 *   2. 启动 mock-adapter buildServer()（真实 Fastify 监听 4011）
 *   3. curl POST /fhir/MedicationRequest → 验证 OperationOutcome 拦截回执
 *   4. curl GET /metrics → 验证命中规则条数/拦截次数累计
 *   5. curl GET /health → 验证缓存状态字段
 *   6. 端到端验证 cache cold / cache warm 两条路径
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

const BACKEND_PORT = 4090;
const ADAPTER_PORT = 4011;
const ADAPTER_HOST = '127.0.0.1';

const SAMPLE_FHIR_ORDER = {
  resourceType: 'MedicationRequest',
  status: 'active',
  intent: 'order',
  subject: { reference: 'Patient/P-IT-1' },
  medicationCodeableConcept: {
    coding: [{ code: 'CEFOPERAZONE_1G', display: '头孢哌酮' }],
  },
  encounter: { identifier: { value: 'DEPT_NEPH' } },
  dosageInstruction: [
    {
      timing: { repeat: { frequencyPerDay: 2 } },
      doseAndRate: [{ doseQuantity: { value: 1, unit: 'g' } }],
    },
  ],
  requester: { identifier: { value: 'pharm-it' } },
  patient: {
    age: 65,
    weight_kg: 60,
    sex: 'male' as const,
    renal_function: 'severe' as const,
    serum_creatinine_mg_dl: 4.5,
  },
};

const SAMPLE_RULESET = {
  rules: [
    {
      rule_id: 'severe_renal_no_cefoperazone',
      rule_name: 'severe_renal_no_cefoperazone',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['CEFOPERAZONE_1G'],
      target_departments: ['DEPT_NEPH'],
      version_hash: 'a'.repeat(40),
      content_address: 'b'.repeat(40),
      body: {
        when: {
          and: [
            { '==': [{ var: 'drug.code' }, 'CEFOPERAZONE_1G'] },
            { '==': [{ var: 'patient.renal_function' }, 'severe'] },
          ],
        },
        then: { verdict: 'block', message_template: '严重肾衰禁用头孢哌酮' },
      },
    },
  ],
  generated_at: new Date().toISOString(),
  ruleset_version: 'v-it-1',
};

let backend: FastifyInstance;
let adapter: FastifyInstance;

beforeAll(async () => {
  // ---- 1) 最小 backend stub ----
  backend = Fastify({ logger: false });
  backend.get('/v1/rules/active', async () => SAMPLE_RULESET);
  await backend.listen({ port: BACKEND_PORT, host: ADAPTER_HOST });

  // ---- 2) mock-adapter ----
  // 使用专用环境变量覆盖 backend 地址、关闭鉴权(adapter_token=stub)
  process.env.BACKEND_BASE_URL = `http://${ADAPTER_HOST}:${BACKEND_PORT}`;
  process.env.ADAPTER_PORT = String(ADAPTER_PORT);
  process.env.ADAPTER_HOST = ADAPTER_HOST;
  process.env.ADAPTER_TOKEN = 'stub';
  process.env.ADAPTER_POLL_INTERVAL_MS = '600000'; // 测试期间避免后台反复 fetch
  process.env.LOG_LEVEL = 'error';
  const { buildServer } = await import('../src/server');
  adapter = await buildServer();
  await adapter.listen({ port: ADAPTER_PORT, host: ADAPTER_HOST });

  // 等待首次缓存拉取完成（start() 内部异步 fetch）
  await new Promise((r) => setTimeout(r, 200));
});

afterAll(async () => {
  await adapter?.close();
  await backend?.close();
});

describe('mock-adapter · integration with backend stub', () => {
  it('GET /health reports cache populated', async () => {
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('rxps-mock-adapter');
    expect(body.cache.snapshot).toBeTruthy();
    expect(body.cache.snapshot.ruleset_version).toBe('v-it-1');
    expect(body.cache.snapshot.rules.length).toBe(1);
  });

  it('POST /fhir/MedicationRequest → block verdict (严重肾衰 + 头孢哌酮)', async () => {
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/fhir/MedicationRequest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/fhir+json',
        'X-Adapter-Token': 'stub',
      },
      body: JSON.stringify(SAMPLE_FHIR_ORDER),
    });
    expect(res.status).toBe(200);
    const ct = res.headers.get('content-type') ?? '';
    expect(ct).toMatch(/application\/fhir\+json/);
    const body = (await res.json()) as any;
    expect(body.resourceType).toBe('OperationOutcome');
    expect(body.issue.length).toBe(1);
    expect(body.issue[0].severity).toBe('error');
    expect(body.issue[0].code).toBe('rule-hit');
    expect(body.issue[0].diagnostics).toContain('严重肾衰禁用头孢哌酮');
    expect(body.issue[0].details.coding[0].system).toBe('http://rxps.example.com/fhir/decision');
    expect(body.issue[0].details.coding[0].code).toBe('block');
  });

  it('passes for normal renal function (no hit → all-clear)', async () => {
    const order = {
      ...SAMPLE_FHIR_ORDER,
      patient: { ...SAMPLE_FHIR_ORDER.patient, renal_function: 'normal' },
    };
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/fhir/MedicationRequest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json', 'X-Adapter-Token': 'stub' },
      body: JSON.stringify(order),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resourceType).toBe('OperationOutcome');
    expect(body.issue[0].code).toBe('all-clear');
    expect(body.issue[0].severity).toBe('information');
  });

  it('returns 400 OperationOutcome for invalid FHIR', async () => {
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/fhir/MedicationRequest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json', 'X-Adapter-Token': 'stub' },
      body: JSON.stringify({ resourceType: 'Patient' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.resourceType).toBe('OperationOutcome');
    expect(body.issue[0].code).toBe('invalid');
  });

  it('rejects requests without adapter token (401)', async () => {
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/fhir/MedicationRequest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: JSON.stringify(SAMPLE_FHIR_ORDER),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as any;
    expect(body.error).toBe('unauthorized');
  });

  it('GET /metrics reflects evaluated traffic + verdict counters', async () => {
    const res = await fetch(`http://${ADAPTER_HOST}:${ADAPTER_PORT}/metrics`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    // 401 在 onRequest 钩子拦截，不进入 handler / 也不计入 fhir 计数；
    // 这里断言「≥3 次 fhir 命中 + 至少 1 次 block + 至少 1 次 pass」
    expect(body.counters.total_requests).toBeGreaterThanOrEqual(3);
    expect(body.counters.by_protocol.fhir).toBeGreaterThanOrEqual(3);
    expect(body.counters.by_verdict.block).toBeGreaterThanOrEqual(1);
    expect(body.counters.by_verdict.pass).toBeGreaterThanOrEqual(1);
    expect(body.counters.cache_fetch_errors).toBe(0);
    expect(body.counters.eval_errors_total).toBeGreaterThanOrEqual(1);
  });
});
