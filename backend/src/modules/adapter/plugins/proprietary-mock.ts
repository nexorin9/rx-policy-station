/**
 * rx-policy-station · backend/modules/adapter · plugins/proprietary-mock
 *
 * 厂商专有协议 mock 适配器：
 *   - decode: 简单 JSON 形态 { patient_hash, drug_code, dose_value?, dose_unit?, department_code, ... }
 *   - encode: { accepted, verdict, hits[], reason, ts }
 *
 * 设计意图：演示「非 FHIR 厂商协议」如何与 FHIR 共存于同一 backend API；
 * 真实场景中可替换为 HIS 厂商私有 SOAP / 自定义 JSON-over-HTTP 等。
 */

import type {
  AdapterPlugin,
  PrescriptionEvalResult,
  PrescriptionOrder,
  RuleHit,
} from './base';

interface ProprietaryOrderRequest {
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

interface ProprietaryOrderResponse {
  accepted: boolean;
  prescription_id: string;
  verdict: 'block' | 'warn' | 'info' | 'pass';
  hits: Array<{
    version_hash: string;
    rule_id: string;
    rule_name?: string;
    category?: string;
    severity: RuleHit['severity'];
    verdict: RuleHit['verdict'];
    message?: string;
    reason?: string;
  }>;
  reason?: string;
  ts: string;
  elapsed_ms: number;
}

export const proprietaryMockPlugin: AdapterPlugin = {
  protocol: 'proprietary',
  name: 'Vendor Proprietary Mock (JSON-over-HTTP)',
  routePrefix: '/proprietary',

  decode(rawBody: unknown, _contentType: string | undefined): PrescriptionOrder {
    if (!rawBody || typeof rawBody !== 'object') {
      throw new Error('proprietary decode: body must be an object');
    }
    const body = rawBody as ProprietaryOrderRequest;
    if (!body.patient_hash || typeof body.patient_hash !== 'string') {
      throw new Error('proprietary decode: patient_hash is required');
    }
    if (!body.drug_code || typeof body.drug_code !== 'string') {
      throw new Error('proprietary decode: drug_code is required');
    }
    if (!body.department_code || typeof body.department_code !== 'string') {
      throw new Error('proprietary decode: department_code is required');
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
  },

  encode(result: PrescriptionEvalResult): { body: unknown; contentType: string } {
    const resp: ProprietaryOrderResponse = {
      accepted: result.accepted,
      prescription_id: result.prescription_id,
      verdict: result.verdict,
      hits: result.hits.map((h) => ({
        version_hash: h.version_hash,
        rule_id: h.rule_id,
        rule_name: h.rule_name,
        category: h.category,
        severity: h.severity,
        verdict: h.verdict,
        message: h.message,
        reason: h.reason,
      })),
      reason: result.reason,
      ts: result.ts,
      elapsed_ms: result.elapsed_ms,
    };
    return { body: resp, contentType: 'application/json' };
  },
};