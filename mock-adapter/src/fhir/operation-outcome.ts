/**
 * rx-policy-station · mock-adapter · FHIR OperationOutcome 构造
 *
 * 把内部 EvalResult[]（命中规则列表）序列化为 FHIR OperationOutcome：
 *   - rxps verdict → FHIR issue.severity 映射：block→error, warn→warning, info→information
 *   - hits=[] 时退化为「all-clear」information issue
 *   - 每条 issue.details.coding 携带 rxps 决策 system + severity
 *   - rollupSeverity(hits) 取最高优先级（block > warn > info）
 */

import type { EvalResult } from '../eval';

export interface FhirOperationOutcome {
  resourceType: 'OperationOutcome';
  id: string;
  issue: Array<{
    severity: 'information' | 'warning' | 'error' | 'fatal';
    code: string;
    diagnostics: string;
    details?: { coding?: Array<{ system?: string; code: string; display?: string }> };
  }>;
}

const RXPS_DECISION_SYSTEM = 'http://rxps.example.com/fhir/decision';

/** rxps severity → FHIR issue.severity */
function verdictToFhirSeverity(
  s: EvalResult['severity'],
): FhirOperationOutcome['issue'][number]['severity'] {
  switch (s) {
    case 'block':
      return 'error';
    case 'warn':
      return 'warning';
    case 'info':
    case 'pass':
    default:
      return 'information';
  }
}

/** severity rollup（最高优先级） */
export function rollupSeverity(hits: EvalResult[]): 'block' | 'warn' | 'info' | 'pass' {
  if (hits.some((h) => h.severity === 'block' && h.hit)) return 'block';
  if (hits.some((h) => h.severity === 'warn' && h.hit)) return 'warn';
  if (hits.some((h) => h.severity === 'info' && h.hit)) return 'info';
  return 'pass';
}

/** encode: EvalResult[] + prescriptionId → FHIR OperationOutcome */
export function encodeFhirOutcome(
  prescriptionId: string,
  hits: EvalResult[],
  overallVerdict: 'block' | 'warn' | 'info' | 'pass',
): FhirOperationOutcome {
  const issue = hits.length === 0
    ? [
        {
          severity: 'information' as const,
          code: 'all-clear',
          diagnostics: 'no rule hit; prescription accepted',
        },
      ]
    : hits.map((h) => ({
        severity: verdictToFhirSeverity(h.severity),
        code: 'rule-hit',
        diagnostics: h.reason
          ? `${h.reason} | version_hash=${h.version_hash.slice(0, 16)}`
          : `rule hit | version_hash=${h.version_hash.slice(0, 16)}`,
        details: {
          coding: [
            {
              system: RXPS_DECISION_SYSTEM,
              code: h.severity,
              display: `${h.severity}`,
            },
          ],
        },
      }));
  // overallVerdict 透传保留用于审计/日志，但 issue 列表已由 hits 充分表达
  void overallVerdict;
  return {
    resourceType: 'OperationOutcome',
    id: prescriptionId,
    issue,
  };
}
