/**
 * rx-policy-station · mock-adapter · 厂商专有协议适配器
 *
 * 简单 JSON-over-HTTP；演示「非 FHIR 厂商协议」如何并存于同一 mock-adapter。
 */

import type { EvalResult } from '../eval';
import type { PrescriptionOrder } from '../fhir/adapter';

export interface ProprietaryOrderRequest {
  patient_hash: string;
  drug_code: string;
  dose_value?: number;
  dose_unit?: string;
  department_code: string;
  prescriber_id?: string;
  route?: string;
  frequency_per_day?: number;
  patient?: PrescriptionOrder['patient'];
}

export interface ProprietaryOrderResponse {
  accepted: boolean;
  prescription_id: string;
  verdict: 'block' | 'warn' | 'info' | 'pass';
  hits: Array<{
    rule_id: string;
    version_hash: string;
    severity: 'block' | 'warn' | 'info' | 'pass';
    hit: boolean;
    reason?: string;
    elapsed_ms: number;
  }>;
  reason?: string;
  ts: string;
  elapsed_ms: number;
}

/** decode：JSON 形态 → PrescriptionOrder（字段名直传；与 spec.md §3 对齐） */
export function decodeProprietary(raw: unknown): PrescriptionOrder {
  if (!raw || typeof raw !== 'object') {
    throw new Error('proprietary decode: body must be a JSON object');
  }
  const body = raw as ProprietaryOrderRequest;
  if (!body.patient_hash || !body.drug_code || !body.department_code) {
    throw new Error('proprietary decode: patient_hash, drug_code, department_code are required');
  }
  return {
    patient_hash: body.patient_hash,
    drug_code: body.drug_code,
    dose_value: body.dose_value,
    dose_unit: body.dose_unit,
    department_code: body.department_code,
    prescriber_id: body.prescriber_id,
    route: body.route,
    frequency_per_day: body.frequency_per_day,
    patient: body.patient,
  };
}

/** encode：PrescriptionEvalResult → JSON 回执 */
export function encodeProprietaryResponse(
  prescriptionId: string,
  hits: EvalResult[],
  overallVerdict: 'block' | 'warn' | 'info' | 'pass',
  overallReason: string | undefined,
  totalElapsed: number,
): ProprietaryOrderResponse {
  return {
    accepted: overallVerdict !== 'block',
    prescription_id: prescriptionId,
    verdict: overallVerdict,
    hits: hits.map((h) => ({
      rule_id: h.rule_id,
      version_hash: h.version_hash,
      severity: h.severity,
      hit: h.hit,
      reason: h.reason,
      elapsed_ms: h.elapsed_ms,
    })),
    reason: overallReason,
    ts: new Date().toISOString(),
    elapsed_ms: totalElapsed,
  };
}