/**
 * rx-policy-station · mock-adapter · FHIR MedicationRequest 资源解析
 *
 * 接收 FHIR R4 MedicationRequest JSON（最小可工作子集），归一化为内部
 * PrescriptionOrder；字段映射与 spec.md §3 契约对齐：
 *   - subject.reference            → patient_hash
 *   - medicationCodeableConcept.coding[0].code → drug_code
 *   - encounter.identifier.value   → department_code
 *   - dosageInstruction[0].doseAndRate[0].doseQuantity → dose_value / dose_unit
 *   - requester.identifier.value   → prescriber_id
 *   - 扩展字段 patient（age/weight_kg/sex/renal_function/...）直传
 *
 * 完整 FHIR R4 规范不在本任务范围（详见 https://hl7.org/fhir/R4/medicationrequest.html）。
 */

export interface FhirMedicationRequest {
  resourceType: string;
  status?: string;
  intent?: string;
  id?: string;
  subject?: { reference?: string };
  medicationCodeableConcept?: {
    coding?: Array<{ code?: string; display?: string; system?: string }>;
  };
  encounter?: { identifier?: { value?: string } };
  dosageInstruction?: Array<{
    timing?: { repeat?: { frequencyPerDay?: number } };
    doseAndRate?: Array<{ doseQuantity?: { value?: number; unit?: string; code?: string } }>;
    route?: { coding?: Array<{ code?: string }> };
  }>;
  requester?: { identifier?: { value?: string } };
  patient?: PrescriptionOrder['patient'];
}

export interface PrescriptionOrder {
  patient_hash: string;
  drug_code: string;
  dose_value?: number;
  dose_unit?: string;
  department_code: string;
  prescriber_id?: string;
  route?: string;
  frequency_per_day?: number;
  patient?: {
    age?: number;
    weight_kg?: number;
    sex?: 'male' | 'female';
    pregnancy?: boolean;
    trimester?: 1 | 2 | 3;
    renal_function?: 'normal' | 'mild' | 'moderate' | 'severe';
    hepatic_function?: 'A' | 'B' | 'C';
    serum_creatinine_mg_dl?: number;
    allergy?: Array<{ drug_code?: string; atc_prefix?: string; reaction?: string }>;
    history?: Array<{ code: string; name?: string }>;
  };
}

/** decode: FHIR MedicationRequest → PrescriptionOrder */
export function decodeFhir(raw: unknown): PrescriptionOrder {
  if (!raw || typeof raw !== 'object') {
    throw new Error('FHIR decode: body must be a JSON object');
  }
  const fhir = raw as FhirMedicationRequest;
  if (fhir.resourceType !== 'MedicationRequest') {
    throw new Error(`FHIR decode: expected resourceType=MedicationRequest, got "${fhir.resourceType}"`);
  }
  const subjectRef = fhir.subject?.reference;
  if (!subjectRef) {
    throw new Error('FHIR decode: subject.reference is required');
  }
  const patient_hash = subjectRef.replace(/^Patient\//, '');
  const drugCode = fhir.medicationCodeableConcept?.coding?.[0]?.code;
  if (!drugCode) {
    throw new Error('FHIR decode: medicationCodeableConcept.coding[0].code is required');
  }
  const di = fhir.dosageInstruction?.[0];
  const dq = di?.doseAndRate?.[0]?.doseQuantity;
  return {
    patient_hash,
    drug_code: drugCode,
    dose_value: dq?.value,
    dose_unit: dq?.unit ?? dq?.code,
    department_code: fhir.encounter?.identifier?.value ?? 'UNKNOWN',
    prescriber_id: fhir.requester?.identifier?.value,
    route: di?.route?.coding?.[0]?.code,
    frequency_per_day: di?.timing?.repeat?.frequencyPerDay,
    patient: fhir.patient,
  };
}
