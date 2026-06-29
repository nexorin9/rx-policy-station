/**
 * rx-policy-station · backend/tests/adapter/integration.test.ts
 *
 * 端到端集成：mock-adapter 视角 + backend 视角在同一 PGlite 实例上协作。
 *   1. backend 注册一个 FHIR 适配器
 *   2. mock-adapter 启动：拉取 /v1/rules/active（这里直接调 loadActiveRuleset 模拟）
 *   3. 一条医嘱进来 → 评估 → 命中规则 → verdict=block
 *   4. mock-adapter 回传心跳 + last_pulled_version
 *   5. 验证：状态面板中「未下发规则数」随 last_pulled_version 更新而下降
 *   6. audit_event 链覆盖 register / heartbeat / prescription.eval
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import {
  registerAdapter,
  heartbeat,
  listAdapters,
} from '../../src/modules/adapter/registry';
import { loadActiveRuleset, preselectCandidates } from '../../src/modules/adapter/poller';
import {
  summarizeStatus,
  countUnpushedRules,
} from '../../src/modules/adapter/status';
import { verifyChain } from '../../src/modules/storage/audit';
import { createVersion } from '../../src/modules/storage/versioning';
import {
  createAdapterRegistry,
  buildEvalContext,
  evalRule,
  registerDefaultBuiltinFunctions,
} from '../../../mock-adapter/src/eval';
import { decodeFhir } from '../../../mock-adapter/src/fhir/adapter';
import fs from 'node:fs';
import path from 'node:path';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    await pg.exec(sql);
  }
});

beforeEach(async () => {
  await pg.exec(`
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER USER;
  `);
  await pg.exec(`
    TRUNCATE TABLE audit_event RESTART IDENTITY CASCADE;
    TRUNCATE TABLE adapter_registration CASCADE;
    TRUNCATE TABLE rule_active_pointer CASCADE;
    TRUNCATE TABLE signoff_ticket CASCADE;
    TRUNCATE TABLE rule_version CASCADE;
    TRUNCATE TABLE rule_definition CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await closePool();
});

// 构造一条「肾功能不全患者禁用头孢哌酮」样例规则
async function seedRule() {
  const rd = await withClient((c) =>
    c.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb) RETURNING id`,
      [
        'severe_renal_no_cefoperazone',
        'dose_limit',
        'block',
        JSON.stringify(['CEFOPERAZONE_1G']),
        JSON.stringify(['DEPT_NEPH', 'DEPT_CARD']),
      ],
    ),
  );
  const ruleId = rd.rows[0]!.id;
  // JSONLogic canonical form: { and: [ { op: [left, right] }, ... ] }
  const expr = {
    and: [
      { '==': [{ var: 'drug.code' }, 'CEFOPERAZONE_1G'] },
      { '==': [{ var: 'patient.renal_function' }, 'severe'] },
    ],
  };
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: {
        name: 'severe_renal_no_cefoperazone',
        category: 'dose_limit',
        severity: 'block',
        target_codes: ['CEFOPERAZONE_1G'],
        target_departments: ['DEPT_NEPH', 'DEPT_CARD'],
        when: expr,
        then: { verdict: 'block', message_template: 'severe 肾衰禁用头孢哌酮' },
      },
      author: 'clin-001',
      state: 'active',
    }),
  );
  await withClient((c) =>
    c.query(
      `INSERT INTO rule_active_pointer (rule_id, version_hash, set_by, prev_version_hash)
       VALUES ($1, $2, $3, NULL)`,
      [ruleId, v.version_hash, 'clin-001'],
    ),
  );
  return { ruleId, versionHash: v.version_hash };
}

describe('integration: register → pull → evaluate → heartbeat → audit', () => {
  it('end-to-end FHIR pipeline emits block verdict + audit chain', async () => {
    // 1) Seed rule
    const { ruleId, versionHash } = await seedRule();
    expect(ruleId).toBeTruthy();

    // 2) Register adapter
    const adapter = await tx((c) =>
      registerAdapter(
        c,
        {
          vendor: 'mock-his',
          protocol: 'fhir',
          endpoint: 'http://his.local/fhir',
          credentials_ref: '/vault/his.json',
        },
        { actor: 'info-001' },
      ),
    );
    expect(adapter.status).toBe('offline');

    // 3) mock-adapter polls /v1/rules/active (here: loadActiveRuleset)
    const snapshot = await withClient((c) => loadActiveRuleset(c));
    expect(snapshot.rules.length).toBe(1);
    expect(snapshot.rules[0]!.version_hash).toBe(versionHash);

    // 4) FHIR request → decode → preselect → eval
    const fhirRequest = {
      resourceType: 'MedicationRequest',
      status: 'active',
      intent: 'order',
      subject: { reference: 'Patient/P-12345' },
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
      requester: { identifier: { value: 'pharm-007' } },
      patient: {
        age: 65,
        weight_kg: 60,
        sex: 'male',
        renal_function: 'severe',
        serum_creatinine_mg_dl: 4.5,
      },
    };
    const order = decodeFhir(fhirRequest);
    expect(order.patient_hash).toBe('P-12345');
    expect(order.drug_code).toBe('CEFOPERAZONE_1G');

    const candidates = preselectCandidates(snapshot, {
      drug_code: order.drug_code,
      department_code: order.department_code,
    });
    expect(candidates.length).toBe(1);

    const reg = createAdapterRegistry();
    registerDefaultBuiltinFunctions(reg);
    const ctx = buildEvalContext(order);
    const evalResults = candidates.map((c) => evalRule(c, ctx, reg));
    expect(evalResults[0]!.hit).toBe(true);
    expect(evalResults[0]!.severity).toBe('block');

    // 5) mock-adapter 心跳 + 上报 last_pulled_version
    const hb = await tx((c) =>
      heartbeat(c, adapter.id, { last_pulled_version: versionHash }, { actor: 'mock-adapter' }),
    );
    expect(hb?.last_pulled_version).toBe(versionHash);

    // 6) 状态面板：未下发规则 = 0（已被此 online adapter 拉取）
    const rows = await withClient((c) => listAdapters(c, {}));
    const summary = await withClient((c) => summarizeStatus(c, rows));
    expect(summary.unpushed_rules).toBe(0);
    expect(summary.by_protocol.fhir).toBe(1);

    // 7) Audit chain 完整
    const chain = await withClient((c) => verifyChain(c));
    expect(chain.ok).toBe(true);
    // 至少有：rule.version.created + adapter.registered + adapter.heartbeat
    expect(chain.total).toBeGreaterThanOrEqual(3);
  });

  it('proprietary mock decode + encode + protocol side-by-side', async () => {
    await seedRule();
    // 同时注册 fhir + proprietary 两种协议 → 验证「多协议并存」
    const fhirAdapter = await tx((c) =>
      registerAdapter(c, { vendor: 'A', protocol: 'fhir', endpoint: 'http://a.example' }, { actor: 'info' }),
    );
    const propAdapter = await tx((c) =>
      registerAdapter(c, { vendor: 'B', protocol: 'proprietary', endpoint: 'http://b.example' }, { actor: 'info' }),
    );
    expect(fhirAdapter.protocol).toBe('fhir');
    expect(propAdapter.protocol).toBe('proprietary');

    const all = await withClient((c) => listAdapters(c, {}));
    expect(all.length).toBe(2);
    expect(new Set(all.map((r) => r.protocol)).size).toBe(2);

    const summary = await withClient((c) => summarizeStatus(c, all));
    expect(summary.by_protocol.fhir).toBe(1);
    expect(summary.by_protocol.proprietary).toBe(1);
    // 都未心跳 → unpushed_rules = 1（无 online adapter）
    expect(summary.unpushed_rules).toBe(1);
  });

  it('handshake without rule seeding: empty ruleset', async () => {
    // 仅注册，无 active rule → snapshot 应为空
    const adapter = await tx((c) =>
      registerAdapter(c, { vendor: 'X', protocol: 'fhir', endpoint: 'http://x.example' }, { actor: 'info' }),
    );
    await tx((c) => heartbeat(c, adapter.id, {}, { actor: 'mock' }));
    const snapshot = await withClient((c) => loadActiveRuleset(c));
    expect(snapshot.rules.length).toBe(0);
    expect(snapshot.ruleset_version).toBe('');
    const allAdapters = await withClient((c) => listAdapters(c, {}));
    const unpushed = await withClient((c) => countUnpushedRules(c, allAdapters));
    expect(unpushed).toBe(0);
  });
});