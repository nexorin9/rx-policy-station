/**
 * rx-policy-station · backend/tests/adapter/plugins.test.ts
 *
 * Task 28：覆盖 AdapterPlugin 插件加载 + 多协议并存 + 协议路由分派。
 *
 * 测试范围（不依赖 DB / 网络）：
 *   1. plugin loader
 *      - loadBuiltinPlugins() 注册 fhir + proprietary
 *      - getDefaultRegistry() 懒加载
 *      - listRegisteredProtocols() 返回正确枚举
 *      - 重复 loadBuiltinPlugins 幂等（不抛错 / 不重复注册）
 *   2. AdapterPluginRegistry
 *      - register 拒绝重复 protocol
 *      - get / has / list 行为
 *   3. 协议路由分派
 *      - encode 返回不同 contentType（fhir → application/fhir+json, proprietary → application/json）
 *      - decode 把不同 rawBody 归一化到同一 PrescriptionOrder 形状
 *      - routePrefix 唯一性
 *   4. 多协议并存
 *      - 同时从 registry 取两个 plugin 不串扰
 *      - encode 互不污染
 *      - 同一 PrescriptionOrder 分别 encode 出来仍保留各自协议标识
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  defaultRegistry,
  type AdapterPlugin,
  type PrescriptionEvalResult,
  type PrescriptionOrder,
} from '../../src/modules/adapter/plugins/base';
import { fhirPlugin } from '../../src/modules/adapter/plugins/fhir';
import { proprietaryMockPlugin } from '../../src/modules/adapter/plugins/proprietary-mock';
import {
  loadBuiltinPlugins,
  getDefaultRegistry,
  listRegisteredProtocols,
} from '../../src/modules/adapter/loader';

describe('plugins: loader', () => {
  beforeEach(() => {
    // 重置 defaultRegistry 状态（避免 vitest 跨 file 共享 module state 污染）
    for (const p of defaultRegistry.list()) {
      // 暴力清理：仅供测试用
      (defaultRegistry as unknown as { map: Map<string, AdapterPlugin> }).map.clear();
    }
  });

  it('loadBuiltinPlugins registers fhir + proprietary', () => {
    loadBuiltinPlugins();
    const prots = listRegisteredProtocols();
    expect(prots.sort()).toEqual(['fhir', 'proprietary']);
    expect(defaultRegistry.has('fhir')).toBe(true);
    expect(defaultRegistry.has('proprietary')).toBe(true);
  });

  it('getDefaultRegistry is lazy-initialized', () => {
    expect(defaultRegistry.list().length).toBe(0);
    const reg = getDefaultRegistry();
    expect(reg.list().length).toBe(2);
    // 二次调用不重复加载
    const reg2 = getDefaultRegistry();
    expect(reg2).toBe(reg);
  });

  it('repeated loadBuiltinPlugins is idempotent (no error, no duplicates)', () => {
    loadBuiltinPlugins();
    loadBuiltinPlugins();
    loadBuiltinPlugins();
    expect(defaultRegistry.list().length).toBe(2);
  });

  it('listRegisteredProtocols returns the right protocols in registration order', () => {
    loadBuiltinPlugins();
    // FHIR 先于 proprietary 注册（与 SQL adapter_protocol enum 顺序对齐）
    expect(listRegisteredProtocols()).toEqual(['fhir', 'proprietary']);
  });
});

describe('plugins: AdapterPluginRegistry', () => {
  beforeEach(() => {
    (defaultRegistry as unknown as { map: Map<string, AdapterPlugin> }).map.clear();
  });

  it('register() throws on duplicate protocol', () => {
    defaultRegistry.register(fhirPlugin);
    expect(() => defaultRegistry.register(fhirPlugin)).toThrow(/already registered/);
  });

  it('get / has / list basic behaviour', () => {
    defaultRegistry.register(fhirPlugin);
    defaultRegistry.register(proprietaryMockPlugin);
    expect(defaultRegistry.get('fhir')?.protocol).toBe('fhir');
    expect(defaultRegistry.get('proprietary')?.name).toContain('Vendor Proprietary');
    expect(defaultRegistry.has('hl7v2')).toBe(false);
    expect(defaultRegistry.list().length).toBe(2);
  });
});

describe('plugins: protocol routing (encode/decode)', () => {
  beforeEach(() => {
    (defaultRegistry as unknown as { map: Map<string, AdapterPlugin> }).map.clear();
    loadBuiltinPlugins();
  });

  // 共享测试样本
  const order: PrescriptionOrder = {
    patient_hash: 'p_abcdef1234567890',
    drug_code: 'CEFOPERAZONE_1G',
    dose_value: 2,
    dose_unit: 'g',
    department_code: 'DEPT_NEPH',
    prescriber_id: 'pharm-007',
    patient: { age: 65, weight_kg: 60, sex: 'male', renal_function: 'severe' },
  };

  const evalResult: PrescriptionEvalResult = {
    prescription_id: 'p_abcdef-CEFOPERAZONE_1G-1700000000',
    protocol: 'fhir', // 协议无关字段；测试时由各 plugin 自行覆盖
    accepted: false,
    verdict: 'block',
    hits: [
      {
        version_hash: 'a1b2c3d4e5f6789012345678',
        rule_id: 'R0001',
        rule_name: 'severe_renal_no_cefoperazone',
        category: 'dose_limit',
        severity: 'block',
        verdict: 'block',
        reason: 'severe 肾衰禁用头孢哌酮',
        message: 'severe 肾衰禁用头孢哌酮',
      },
    ],
    reason: 'severe 肾衰禁用头孢哌酮',
    ts: '2026-06-29T10:00:00.000Z',
    elapsed_ms: 7,
  };

  it('FHIR encode returns application/fhir+json + OperationOutcome', () => {
    const { body, contentType } = fhirPlugin.encode(evalResult);
    expect(contentType).toBe('application/fhir+json');
    const outcome = body as { resourceType: string; id: string; issue: unknown[] };
    expect(outcome.resourceType).toBe('OperationOutcome');
    expect(outcome.id).toBe(evalResult.prescription_id);
    expect(Array.isArray(outcome.issue)).toBe(true);
    expect(outcome.issue.length).toBe(1);
    // 至少有 verdict / diagnostics 字段
    const issue = (outcome.issue as Array<Record<string, unknown>>)[0]!;
    expect(issue.severity).toBe('error'); // block → error
    expect(issue.diagnostics).toContain('severe 肾衰禁用头孢哌酮');
  });

  it('proprietary encode returns application/json + custom response', () => {
    const { body, contentType } = proprietaryMockPlugin.encode(evalResult);
    expect(contentType).toBe('application/json');
    const resp = body as {
      accepted: boolean;
      prescription_id: string;
      verdict: string;
      hits: unknown[];
      ts: string;
      elapsed_ms: number;
    };
    expect(resp.prescription_id).toBe(evalResult.prescription_id);
    expect(resp.verdict).toBe('block');
    expect(resp.accepted).toBe(false);
    expect(resp.hits.length).toBe(1);
    expect(resp.ts).toBe(evalResult.ts);
    expect(resp.elapsed_ms).toBe(evalResult.elapsed_ms);
  });

  it('encode results do not pollute each other', () => {
    const fhirOut = fhirPlugin.encode(evalResult);
    const propOut = proprietaryMockPlugin.encode(evalResult);
    expect((fhirOut.body as { resourceType?: string }).resourceType).toBe('OperationOutcome');
    expect((propOut.body as { resourceType?: string }).resourceType).toBeUndefined();
    expect((propOut.body as { accepted: boolean }).accepted).toBe(false);
  });

  it('FHIR decode parses MedicationRequest subset → PrescriptionOrder', () => {
    const fhirReq = {
      resourceType: 'MedicationRequest',
      status: 'active',
      intent: 'order',
      subject: { reference: `Patient/${order.patient_hash}` },
      medicationCodeableConcept: { coding: [{ code: order.drug_code }] },
      encounter: { identifier: { value: order.department_code } },
      requester: { identifier: { value: order.prescriber_id } },
      dosageInstruction: [
        {
          doseAndRate: [{ doseQuantity: { value: 2, unit: 'g' } }],
        },
      ],
    };
    const decoded = fhirPlugin.decode(fhirReq, 'application/fhir+json');
    expect(decoded.patient_hash).toBe(order.patient_hash);
    expect(decoded.drug_code).toBe(order.drug_code);
    expect(decoded.department_code).toBe(order.department_code);
    expect(decoded.dose_value).toBe(2);
    expect(decoded.dose_unit).toBe('g');
  });

  it('proprietary decode parses JSON body → PrescriptionOrder', () => {
    const propReq = {
      patient_hash: order.patient_hash,
      drug_code: order.drug_code,
      dose_value: order.dose_value,
      dose_unit: order.dose_unit,
      department_code: order.department_code,
      prescriber_id: order.prescriber_id,
      patient: order.patient,
    };
    const decoded = proprietaryMockPlugin.decode(propReq, 'application/json');
    expect(decoded.patient_hash).toBe(order.patient_hash);
    expect(decoded.drug_code).toBe(order.drug_code);
    expect(decoded.dose_value).toBe(2);
  });

  it('FHIR decode rejects non-MedicationRequest', () => {
    expect(() => fhirPlugin.decode({ resourceType: 'Other' }, 'application/fhir+json'))
      .toThrow(/MedicationRequest/);
  });

  it('proprietary decode rejects body without required fields', () => {
    expect(() => proprietaryMockPlugin.decode({}, 'application/json'))
      .toThrow(/patient_hash/);
    expect(() =>
      proprietaryMockPlugin.decode({ patient_hash: 'p' }, 'application/json'),
    ).toThrow(/drug_code/);
    expect(() =>
      proprietaryMockPlugin.decode(
        { patient_hash: 'p', drug_code: 'D1' },
        'application/json',
      ),
    ).toThrow(/department_code/);
  });

  it('routePrefix is unique per protocol', () => {
    expect(fhirPlugin.routePrefix).toBe('/fhir');
    expect(proprietaryMockPlugin.routePrefix).toBe('/proprietary');
    const allPrefixes = defaultRegistry.list().map((p) => p.routePrefix);
    expect(new Set(allPrefixes).size).toBe(allPrefixes.length);
  });

  it('protocol metadata differs', () => {
    expect(fhirPlugin.protocol).toBe('fhir');
    expect(proprietaryMockPlugin.protocol).toBe('proprietary');
    expect(fhirPlugin.name).not.toBe(proprietaryMockPlugin.name);
  });
});

describe('plugins: multi-protocol coexistence', () => {
  beforeEach(() => {
    (defaultRegistry as unknown as { map: Map<string, AdapterPlugin> }).map.clear();
    loadBuiltinPlugins();
  });

  it('both protocols can be retrieved independently', () => {
    const fhir = defaultRegistry.get('fhir');
    const prop = defaultRegistry.get('proprietary');
    expect(fhir).toBeDefined();
    expect(prop).toBeDefined();
    expect(fhir).not.toBe(prop);
  });

  it('encoded outputs differ in shape (FHIR = OperationOutcome, proprietary = flat JSON)', () => {
    const evalResult: PrescriptionEvalResult = {
      prescription_id: 'P1',
      protocol: 'fhir',
      accepted: true,
      verdict: 'pass',
      hits: [],
      ts: '2026-06-29T10:00:00.000Z',
      elapsed_ms: 3,
    };
    const fhirOut = fhirPlugin.encode(evalResult);
    const propOut = proprietaryMockPlugin.encode(evalResult);
    expect(fhirOut.contentType).toBe('application/fhir+json');
    expect(propOut.contentType).toBe('application/json');
    expect((fhirOut.body as { resourceType: string }).resourceType).toBe('OperationOutcome');
    expect((propOut.body as { verdict: string }).verdict).toBe('pass');
    expect((propOut.body as { accepted: boolean }).accepted).toBe(true);
  });

  it('decode/encode round-trip preserves data per protocol', () => {
    // FHIR 路径
    const fhirReq = {
      resourceType: 'MedicationRequest',
      status: 'active',
      intent: 'order',
      subject: { reference: 'Patient/p_round_trip_test' },
      medicationCodeableConcept: { coding: [{ code: 'AMOX_500' }] },
      encounter: { identifier: { value: 'DEPT_INTERN' } },
    };
    const fhirOrder = fhirPlugin.decode(fhirReq, 'application/fhir+json');
    expect(fhirOrder.patient_hash).toBe('p_round_trip_test');
    expect(fhirOrder.drug_code).toBe('AMOX_500');

    // proprietary 路径
    const propReq = {
      patient_hash: 'p_round_trip_test',
      drug_code: 'AMOX_500',
      department_code: 'DEPT_INTERN',
    };
    const propOrder = proprietaryMockPlugin.decode(propReq, 'application/json');
    expect(propOrder.patient_hash).toBe('p_round_trip_test');
    expect(propOrder.drug_code).toBe('AMOX_500');

    // 两条路径归一化到同一 PrescriptionOrder 形状
    expect(fhirOrder.patient_hash).toBe(propOrder.patient_hash);
    expect(fhirOrder.drug_code).toBe(propOrder.drug_code);
    expect(fhirOrder.department_code).toBe(propOrder.department_code);
  });

  it('all plugins expose the same AdapterPlugin surface', () => {
    for (const p of defaultRegistry.list()) {
      expect(p.protocol).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.routePrefix).toMatch(/^\//);
      expect(typeof p.decode).toBe('function');
      expect(typeof p.encode).toBe('function');
    }
  });
});
