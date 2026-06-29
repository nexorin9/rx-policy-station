/**
 * rx-policy-station · backend/modules/adapter · plugins/fhir
 *
 * FHIR MedicationRequest 子集适配器：
 *   - decode: 把 FHIR MedicationRequest JSON 归一化为 PrescriptionOrder
 *   - encode: 把 PrescriptionEvalResult 序列化为 FHIR OperationOutcome（嵌入 MedicationRequest.contained）
 *
 * 仅实现最小可工作子集（MVP）：
 *   - 必填字段：resourceType, status, intent, subject.reference, medicationCodeableConcept
 *   - 拓展字段：encounter.department, dosageInstruction, dispenseRequest
 *   - 完整 FHIR R4 规范不在本任务范围；详见 https://hl7.org/fhir/R4/medicationrequest.html
 */

import type {
  AdapterPlugin,
  PrescriptionEvalResult,
  PrescriptionOrder,
  RuleHit,
} from './base';

/** FHIR MedicationRequest 子集（仅定义我们需要的字段） */
export interface FhirMedicationRequest {
  resourceType: 'MedicationRequest';
  id?: string;
  status: string;
  intent: string;
  /** subject: { reference: "Patient/<hash>" } → patient_hash */
  subject: { reference: string };
  /** medicationCodeableConcept: { coding: [{ code, display?, system? }] } → drug_code */
  medicationCodeableConcept: {
    coding: Array<{ code: string; display?: string; system?: string }>;
  };
  /** encounter: { identifier: { value: "<dept_code>" } } → department_code */
  encounter?: { identifier?: { value?: string } };
  /** dosageInstruction: [{ timing, doseAndRate, route }] */
  dosageInstruction?: Array<{
    timing?: { repeat?: { frequencyPerDay?: number } };
    doseAndRate?: Array<{
      doseQuantity?: { value?: number; unit?: string; system?: string; code?: string };
    }>;
    route?: { coding?: Array<{ code?: string; display?: string }> };
  }>;
  /** requester: { identifier: { value: "<prescriber_id>" } } */
  requester?: { identifier?: { value?: string } };
  /** patient 临床属性（扩展字段，FHIR 不要求；按 spec.md §3 契约承载） */
  patient?: PrescriptionOrder['patient'];
}

/** FHIR OperationOutcome 子集 */
export interface FhirOperationOutcome {
  resourceType: 'OperationOutcome';
  id: string;
  issue: Array<{
    severity: 'information' | 'warning' | 'error' | 'fatal';
    code: string;
    diagnostics: string;
    details?: { coding?: Array<{ system?: string; code: string; display?: string }> };
  }>;
  /** 嵌入 MedicationRequest（保留原始请求，便于回查） */
  contained?: FhirMedicationRequest[];
}

const RXPS_DECISION_SYSTEM = 'http://rxps.example.com/fhir/decision';

/** severity 映射：rxps verdict → FHIR issue.severity */
function verdictToFhirSeverity(v: RuleHit['verdict']): FhirOperationOutcome['issue'][number]['severity'] {
  switch (v) {
    case 'block':
      return 'error';
    case 'warn':
      return 'warning';
    case 'info':
      return 'information';
    case 'pass':
    default:
      return 'information';
  }
}

/** severity 映射：rxps rule severity → OperationOutcome 顶层 severity（最高优先级命中） */
function rollupSeverity(hits: RuleHit[]): FhirOperationOutcome['issue'][number]['severity'] {
  if (hits.some((h) => h.verdict === 'block')) return 'error';
  if (hits.some((h) => h.verdict === 'warn')) return 'warning';
  return 'information';
}

/** 从 FHIR MedicationRequest 中提取 patient_hash */
function extractPatientHash(subject: { reference: string } | undefined): string {
  if (!subject) throw new Error('FHIR MedicationRequest.subject is required');
  const m = subject.reference.match(/^Patient\/(.+)$/);
  return m ? m[1]! : subject.reference;
}

/** 从 medicationCodeableConcept.coding[0].code 取 drug_code */
function extractDrugCode(fhir: FhirMedicationRequest): string {
  const c = fhir.medicationCodeableConcept.coding[0];
  if (!c?.code) throw new Error('FHIR MedicationRequest.medicationCodeableConcept.coding[0].code is required');
  return c.code;
}

export const fhirPlugin: AdapterPlugin = {
  protocol: 'fhir',
  name: 'FHIR MedicationRequest (R4 subset)',
  routePrefix: '/fhir',

  decode(rawBody: unknown, _contentType: string | undefined): PrescriptionOrder {
    if (!rawBody || typeof rawBody !== 'object') {
      throw new Error('FHIR decode: body must be an object');
    }
    const fhir = rawBody as FhirMedicationRequest;
    if (fhir.resourceType !== 'MedicationRequest') {
      throw new Error(`FHIR decode: resourceType must be MedicationRequest, got ${fhir.resourceType ?? 'undefined'}`);
    }
    if (!fhir.intent) {
      throw new Error('FHIR decode: MedicationRequest.intent is required');
    }

    const patient_hash = extractPatientHash(fhir.subject);
    const drug_code = extractDrugCode(fhir);

    const deptFromEncounter = fhir.encounter?.identifier?.value;

    // dosageInstruction: 取第一条
    const di = fhir.dosageInstruction?.[0];
    const doseQty = di?.doseAndRate?.[0]?.doseQuantity;
    const freq = di?.timing?.repeat?.frequencyPerDay;
    const routeCode = di?.route?.coding?.[0]?.code;

    const order: PrescriptionOrder = {
      patient_hash,
      drug_code,
      department_code: deptFromEncounter ?? 'UNKNOWN',
      prescriber_id: fhir.requester?.identifier?.value,
      dose_value: doseQty?.value,
      dose_unit: doseQty?.unit ?? doseQty?.code,
      frequency_per_day: freq,
      route: routeCode,
      patient: fhir.patient ?? undefined,
    };
    return order;
  },

  encode(result: PrescriptionEvalResult): { body: unknown; contentType: string } {
    const highest = rollupSeverity(result.hits);
    const outcome: FhirOperationOutcome = {
      resourceType: 'OperationOutcome',
      id: result.prescription_id,
      issue: result.hits.length === 0
        ? [
            {
              severity: 'information',
              code: 'all-clear',
              diagnostics: 'no rule hit; prescription accepted',
            },
          ]
        : result.hits.map((h, idx) => ({
            severity: verdictToFhirSeverity(h.verdict),
            code: 'rule-hit',
            diagnostics: h.reason ?? h.message ?? `rule ${h.rule_name ?? h.version_hash.slice(0, 8)} matched`,
            details: {
              coding: [
                {
                  system: RXPS_DECISION_SYSTEM,
                  code: h.verdict,
                  display: `${h.category ?? ''} · ${h.severity} · ${h.version_hash.slice(0, 8)}`.trim(),
                },
              ],
            },
            // FHIR OperationOutcome.issue 字段允许 extension；这里用 [].extension 形式保留版本哈希
            // （简化：用 diagnostics 写入 hash，details 写入 verdict 编码）
          })),
      contained: undefined,
    };
    // 在 issue[0].diagnostics 之后追加 rule 标识（便于审计回查）
    for (let i = 0; i < outcome.issue.length && i < result.hits.length; i++) {
      const hit = result.hits[i]!;
      outcome.issue[i]!.diagnostics += ` | version_hash=${hit.version_hash.slice(0, 16)}`;
    }
    void highest;
    return { body: outcome, contentType: 'application/fhir+json' };
  },
};