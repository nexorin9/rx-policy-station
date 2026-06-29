/**
 * rx-policy-station · mock-adapter · FHIR adapter 桶（barrel）
 *
 * 拆分后保留 `import ... from '../fhir/adapter'` 的向后兼容入口：
 *   - medication-request.ts → decodeFhir / 类型
 *   - operation-outcome.ts  → encodeFhirOutcome / rollupSeverity
 *   - preselect 留在此处（属"adapter 编排"职责，跨协议可能复用）
 */

import type { EvalCandidate } from '../eval';
import type { EvalResult } from '../eval';
import type { PrescriptionOrder } from './medication-request';

export {
  decodeFhir,
  type FhirMedicationRequest,
  type PrescriptionOrder,
} from './medication-request';

export {
  encodeFhirOutcome,
  rollupSeverity,
  type FhirOperationOutcome,
} from './operation-outcome';

/** 预筛选：仅评估与本条医嘱相关的规则 */
export function preselect(
  candidates: EvalCandidate[],
  order: PrescriptionOrder,
): EvalCandidate[] {
  return candidates.filter((rule) => {
    const codes = rule.target_codes ?? [];
    const depts = rule.target_departments ?? [];
    const drugMatch = codes.length === 0 || codes.includes(order.drug_code);
    const deptMatch = depts.length === 0 || depts.includes(order.department_code);
    return drugMatch && deptMatch;
  });
}

/** 重导出以兼容既有 `import type { EvalResult }` */
export type { EvalResult };
