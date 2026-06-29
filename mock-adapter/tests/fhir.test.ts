/**
 * rx-policy-station · mock-adapter · FHIR 单元测试
 *
 * 覆盖：
 *   1. decodeFhir：必填字段缺失 / 资源类型错误 / 字段映射（subject/medication/encounter/dosage/requester/patient）
 *   2. encodeFhirOutcome：空命中 → all-clear；非空命中 → issue 列表 + 严重度映射
 *   3. rollupSeverity：block > warn > info > pass
 *   4. preselect：按 drug_code + department_code 过滤
 *   5. evalRule 走通 happy path：1 条样例规则 + 1 条样例 FHIR 医嘱 → 命中 → block verdict
 */
import { describe, it, expect } from 'vitest';
import {
  decodeFhir,
  encodeFhirOutcome,
  rollupSeverity,
  preselect,
} from '../src/fhir/adapter';
import {
  createAdapterRegistry,
  buildEvalContext,
  evalRule,
  registerDefaultBuiltinFunctions,
  type EvalCandidate,
  type EvalResult,
} from '../src/eval';

describe('FHIR · decodeFhir', () => {
  it('rejects non-object body', () => {
    expect(() => decodeFhir(null)).toThrow(/body must be a JSON object/);
    expect(() => decodeFhir('hello')).toThrow(/body must be a JSON object/);
  });

  it('rejects wrong resourceType', () => {
    expect(() => decodeFhir({ resourceType: 'Patient' })).toThrow(/resourceType=MedicationRequest/);
  });

  it('rejects missing subject.reference', () => {
    expect(() =>
      decodeFhir({
        resourceType: 'MedicationRequest',
        medicationCodeableConcept: { coding: [{ code: 'D001' }] },
      }),
    ).toThrow(/subject\.reference is required/);
  });

  it('rejects missing drug code', () => {
    expect(() =>
      decodeFhir({
        resourceType: 'MedicationRequest',
        subject: { reference: 'Patient/P-1' },
        medicationCodeableConcept: { coding: [{}] },
      }),
    ).toThrow(/medicationCodeableConcept\.coding\[0\]\.code is required/);
  });

  it('strips Patient/ prefix from subject.reference', () => {
    const order = decodeFhir({
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-12345' },
      medicationCodeableConcept: { coding: [{ code: 'CEFOPERAZONE_1G' }] },
      encounter: { identifier: { value: 'DEPT_NEPH' } },
    });
    expect(order.patient_hash).toBe('P-12345');
    expect(order.drug_code).toBe('CEFOPERAZONE_1G');
    expect(order.department_code).toBe('DEPT_NEPH');
  });

  it('keeps raw subject.reference when no Patient/ prefix', () => {
    const order = decodeFhir({
      resourceType: 'MedicationRequest',
      subject: { reference: 'RAW-HASH-99' },
      medicationCodeableConcept: { coding: [{ code: 'D001' }] },
    });
    expect(order.patient_hash).toBe('RAW-HASH-99');
  });

  it('maps dosageInstruction + requester + patient extension', () => {
    const order = decodeFhir({
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-9' },
      medicationCodeableConcept: { coding: [{ code: 'D001' }] },
      encounter: { identifier: { value: 'DEPT_ICU' } },
      dosageInstruction: [
        {
          timing: { repeat: { frequencyPerDay: 3 } },
          doseAndRate: [{ doseQuantity: { value: 0.5, unit: 'g' } }],
          route: { coding: [{ code: 'IV' }] },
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
    });
    expect(order.dose_value).toBe(0.5);
    expect(order.dose_unit).toBe('g');
    expect(order.frequency_per_day).toBe(3);
    expect(order.route).toBe('IV');
    expect(order.prescriber_id).toBe('pharm-007');
    expect(order.patient?.renal_function).toBe('severe');
    expect(order.patient?.age).toBe(65);
  });

  it('falls back department_code to UNKNOWN when encounter missing', () => {
    const order = decodeFhir({
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-1' },
      medicationCodeableConcept: { coding: [{ code: 'D001' }] },
    });
    expect(order.department_code).toBe('UNKNOWN');
  });

  it('uses dq.code when dq.unit missing', () => {
    const order = decodeFhir({
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-1' },
      medicationCodeableConcept: { coding: [{ code: 'D001' }] },
      dosageInstruction: [
        { doseAndRate: [{ doseQuantity: { value: 1, code: 'mg' } }] },
      ],
    });
    expect(order.dose_value).toBe(1);
    expect(order.dose_unit).toBe('mg');
  });
});

describe('FHIR · encodeFhirOutcome', () => {
  it('emits all-clear when no hits', () => {
    const out = encodeFhirOutcome('rx-1', [], 'pass');
    expect(out.resourceType).toBe('OperationOutcome');
    expect(out.id).toBe('rx-1');
    expect(out.issue).toHaveLength(1);
    expect(out.issue[0]!.severity).toBe('information');
    expect(out.issue[0]!.code).toBe('all-clear');
  });

  it('maps block → error, warn → warning, info → information', () => {
    const hits: EvalResult[] = [
      { rule_id: 'R1', version_hash: 'h'.repeat(40), severity: 'block', hit: true, reason: 'r1', elapsed_ms: 1 },
      { rule_id: 'R2', version_hash: 'h'.repeat(40), severity: 'warn', hit: true, reason: 'r2', elapsed_ms: 1 },
      { rule_id: 'R3', version_hash: 'h'.repeat(40), severity: 'info', hit: true, reason: 'r3', elapsed_ms: 1 },
    ];
    const out = encodeFhirOutcome('rx-2', hits, 'block');
    expect(out.issue).toHaveLength(3);
    expect(out.issue[0]!.severity).toBe('error');
    expect(out.issue[1]!.severity).toBe('warning');
    expect(out.issue[2]!.severity).toBe('information');
    expect(out.issue[0]!.code).toBe('rule-hit');
    expect(out.issue[0]!.diagnostics).toMatch(/^r1 \| version_hash=/);
    expect(out.issue[0]!.details?.coding?.[0]?.system).toBe('http://rxps.example.com/fhir/decision');
    expect(out.issue[0]!.details?.coding?.[0]?.code).toBe('block');
  });

  it('omits reason from diagnostics when undefined', () => {
    const hits: EvalResult[] = [
      { rule_id: 'R1', version_hash: 'h'.repeat(40), severity: 'warn', hit: true, elapsed_ms: 1 },
    ];
    const out = encodeFhirOutcome('rx-3', hits, 'warn');
    expect(out.issue[0]!.diagnostics).toMatch(/^rule hit \| version_hash=/);
  });
});

describe('FHIR · rollupSeverity', () => {
  it('returns block when any block hit', () => {
    const hits: EvalResult[] = [
      { rule_id: 'a', version_hash: 'h'.repeat(40), severity: 'warn', hit: true, elapsed_ms: 0 },
      { rule_id: 'b', version_hash: 'h'.repeat(40), severity: 'block', hit: true, elapsed_ms: 0 },
    ];
    expect(rollupSeverity(hits)).toBe('block');
  });
  it('returns warn when no block, any warn', () => {
    const hits: EvalResult[] = [
      { rule_id: 'a', version_hash: 'h'.repeat(40), severity: 'info', hit: true, elapsed_ms: 0 },
      { rule_id: 'b', version_hash: 'h'.repeat(40), severity: 'warn', hit: true, elapsed_ms: 0 },
    ];
    expect(rollupSeverity(hits)).toBe('warn');
  });
  it('returns info when only info hits', () => {
    const hits: EvalResult[] = [
      { rule_id: 'a', version_hash: 'h'.repeat(40), severity: 'info', hit: true, elapsed_ms: 0 },
    ];
    expect(rollupSeverity(hits)).toBe('info');
  });
  it('returns pass when no hits', () => {
    expect(rollupSeverity([])).toBe('pass');
  });
  it('ignores non-hit rows (severity present but hit=false)', () => {
    const hits: EvalResult[] = [
      { rule_id: 'a', version_hash: 'h'.repeat(40), severity: 'block', hit: false, elapsed_ms: 0 },
    ];
    expect(rollupSeverity(hits)).toBe('pass');
  });
});

describe('FHIR · preselect', () => {
  const baseCand: EvalCandidate = {
    rule_id: 'R-1',
    rule_name: 'demo',
    category: 'dose_limit',
    severity: 'block',
    target_codes: ['D001'],
    target_departments: ['DEPT_ICU'],
    version_hash: 'h'.repeat(40),
    content_address: 'h'.repeat(40),
    body: {},
  };
  it('keeps rule when drug + department both match', () => {
    const r = preselect([baseCand], {
      patient_hash: 'P', drug_code: 'D001', department_code: 'DEPT_ICU',
    });
    expect(r).toHaveLength(1);
  });
  it('drops rule when drug code mismatch', () => {
    const r = preselect([baseCand], {
      patient_hash: 'P', drug_code: 'D002', department_code: 'DEPT_ICU',
    });
    expect(r).toHaveLength(0);
  });
  it('drops rule when department mismatch', () => {
    const r = preselect([baseCand], {
      patient_hash: 'P', drug_code: 'D001', department_code: 'DEPT_OTHER',
    });
    expect(r).toHaveLength(0);
  });
  it('keeps rule with empty target_codes (applies to all drugs)', () => {
    const r = preselect([{ ...baseCand, target_codes: [] }], {
      patient_hash: 'P', drug_code: 'D999', department_code: 'DEPT_ICU',
    });
    expect(r).toHaveLength(1);
  });
  it('keeps rule with empty target_departments (applies to all depts)', () => {
    const r = preselect([{ ...baseCand, target_departments: [] }], {
      patient_hash: 'P', drug_code: 'D001', department_code: 'DEPT_X',
    });
    expect(r).toHaveLength(1);
  });
});

describe('FHIR · end-to-end evaluate via evalRule', () => {
  it('decodes FHIR → preselect → evaluate → block verdict', () => {
    const fhir = {
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-12345' },
      medicationCodeableConcept: { coding: [{ code: 'CEFOPERAZONE_1G' }] },
      encounter: { identifier: { value: 'DEPT_NEPH' } },
      dosageInstruction: [{ doseAndRate: [{ doseQuantity: { value: 1, unit: 'g' } }] }],
      requester: { identifier: { value: 'pharm-007' } },
      patient: { age: 65, weight_kg: 60, sex: 'male' as const, renal_function: 'severe' as const },
    };
    const order = decodeFhir(fhir);
    const candidate: EvalCandidate = {
      rule_id: 'severe_renal_no_cefoperazone',
      rule_name: 'severe_renal_no_cefoperazone',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['CEFOPERAZONE_1G'],
      target_departments: ['DEPT_NEPH'],
      version_hash: 'v'.repeat(40),
      content_address: 'c'.repeat(40),
      body: {
        when: {
          and: [
            { '==': [{ var: 'drug.code' }, 'CEFOPERAZONE_1G'] },
            { '==': [{ var: 'patient.renal_function' }, 'severe'] },
          ],
        },
        then: { verdict: 'block', message_template: '严重肾衰禁用头孢哌酮' },
      },
    };
    const cands = preselect([candidate], order);
    expect(cands).toHaveLength(1);
    const reg = createAdapterRegistry();
    registerDefaultBuiltinFunctions(reg);
    const ctx = buildEvalContext(order);
    const evals = cands.map((c) => evalRule(c, ctx, reg));
    expect(evals[0]!.hit).toBe(true);
    expect(evals[0]!.severity).toBe('block');
    const hits = evals.filter((e) => e.hit);
    const verdict = rollupSeverity(hits);
    const outcome = encodeFhirOutcome('rx-demo', hits, verdict);
    expect(outcome.issue[0]!.severity).toBe('error');
    expect(outcome.issue[0]!.code).toBe('rule-hit');
    expect(outcome.issue[0]!.diagnostics).toContain('严重肾衰禁用头孢哌酮');
  });

  it('passes when patient renal_function normal', () => {
    const fhir = {
      resourceType: 'MedicationRequest',
      subject: { reference: 'Patient/P-9' },
      medicationCodeableConcept: { coding: [{ code: 'CEFOPERAZONE_1G' }] },
      encounter: { identifier: { value: 'DEPT_NEPH' } },
      patient: { age: 40, weight_kg: 70, sex: 'male' as const, renal_function: 'normal' as const },
    };
    const order = decodeFhir(fhir);
    const candidate: EvalCandidate = {
      rule_id: 'r1', rule_name: 'r1', category: 'dose_limit', severity: 'block',
      target_codes: ['CEFOPERAZONE_1G'], target_departments: ['DEPT_NEPH'],
      version_hash: 'v'.repeat(40), content_address: 'c'.repeat(40),
      body: {
        when: { '==': [{ var: 'patient.renal_function' }, 'severe'] },
        then: { verdict: 'block', message_template: '肾衰禁忌' },
      },
    };
    const reg = createAdapterRegistry();
    registerDefaultBuiltinFunctions(reg);
    const ctx = buildEvalContext(order);
    const evals = [candidate].map((c) => evalRule(c, ctx, reg));
    expect(evals[0]!.hit).toBe(false);
    expect(rollupSeverity(evals.filter((e) => e.hit))).toBe('pass');
  });
});
