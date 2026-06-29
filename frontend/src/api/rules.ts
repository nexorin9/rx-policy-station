import { apiRequest } from './client';
import {
  ListRulesQuery,
  ListRulesResponse,
  Rule,
  RuleCategory,
  RuleSeverity,
  RuleState,
} from '../types/rule';

/**
 * Strip undefined / null / '' values from a query object so the URL builder
 * in client.ts does not see noise.
 */
function compact(q: ListRulesQuery | undefined): Record<string, string | number | undefined> {
  if (!q) return {};
  const out: Record<string, string | number | undefined> = {};
  if (q.state) out.state = q.state;
  if (q.category) out.category = q.category;
  if (q.severity) out.severity = q.severity;
  if (q.q) out.q = q.q;
  if (q.limit !== undefined) out.limit = q.limit;
  if (q.offset !== undefined) out.offset = q.offset;
  return out;
}

/**
 * Fetch the rule list with optional filters / pagination.
 * Backend may not yet exist (task 11 ships UI first); callers should
 * handle ApiError(0) as "no backend yet" and fall back to a stub list.
 */
export async function listRules(query: ListRulesQuery = {}): Promise<ListRulesResponse> {
  return apiRequest<ListRulesResponse>('/rules', { query: compact(query) });
}

/**
 * Fetch a single rule by id.
 */
export async function getRule(id: string): Promise<Rule> {
  return apiRequest<Rule>(`/rules/${encodeURIComponent(id)}`);
}

/**
 * Re-export domain types so consumers can do `import { listRules, Rule }`.
 */
export type {
  Rule,
  RuleState,
  RuleCategory,
  RuleSeverity,
  ListRulesQuery,
  ListRulesResponse,
};
