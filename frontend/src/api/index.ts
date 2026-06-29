export { apiRequest, ApiError } from './client';
export type { ApiErrorShape, RequestOptions } from './client';
export { listRules, getRule } from './rules';
export { validateRule, validateRuleLocally, validateRuleOnServer } from './dsl';
export {
  listVersions,
  getVersion,
  diffVersions,
  rollbackTo,
  safeListVersions,
  safeDiff,
  safeRollback,
  stubVersionsFor,
  stubDiff,
} from './versioning';
export {
  verifyChain,
  exportBundle,
  verifyBundle,
  exportPdf,
  downloadJsonLd,
  downloadPdf,
} from './audit';
export type {
  VerifyChainFilter,
  VerifyChainResult,
  ExportBundleInput,
  JsonLdBundle,
  VerifyBundleResult,
} from './audit';
export {
  RULE_STATES,
  RULE_SEVERITIES,
  RULE_CATEGORIES,
  RULE_STATE_LABEL,
  RULE_SEVERITY_LABEL,
  RULE_CATEGORY_LABEL,
} from '../types/rule';
export type {
  Rule,
  RuleState,
  RuleCategory,
  RuleSeverity,
  ListRulesQuery,
  ListRulesResponse,
} from '../types/rule';
export { DSL_OPERATORS, DSL_FUNCTIONS, DSL_VARIABLES } from '../types/dsl';
export type {
  ExprNode,
  RuleBody,
  DslVerdict,
  DslError,
  DslValidateResult,
  DslThen,
} from '../types/dsl';
export type {
  RuleVersion,
  VersionDiff,
  RollbackResult,
  ListVersionsResponse,
} from '../types/versioning';
export { preflightByVersionHash, preflightByCandidate, preflightSafe } from './preflight';
export type {
  PreflightCandidateInput,
  PreflightExistingInput,
  PreflightRequestBody,
  PreflightResponse,
  PreflightHintsData,
  PreflightConflictData,
  PreflightCoverageGapData,
  PreflightSuggestionData,
} from './preflight';
export {
  listTickets,
  getTicket,
  approveTicket,
  rejectTicket,
  forceRetireTicket,
  safeListTickets,
  safeApprove,
  safeReject,
  safeForceRetire,
  fetchPreflightForTicket,
  makeSignatureStub,
  stubTicketsFor,
} from './signoff';
export type {
  SignoffTicket,
  SignoffTicketState,
  SignoffActionResult,
  SignoffSignatureInput,
  ListTicketsQuery,
  ListTicketsResponse,
  ApproveTicketInput,
  RejectTicketInput,
  ForceRetireTicketInput,
  SafeListResult,
  SafeActionResult,
} from './signoff';
export { SIGNOFF_TICKET_STATES, SIGNOFF_STATE_LABEL } from './signoff';
export {
  listAdapters,
  getAdapter,
  registerAdapter,
  deleteAdapter,
  heartbeatAdapter,
  setAdapterEnabled,
  getAdapterStatus,
  safeListAdapters,
  safeGetAdapterStatus,
  STUB_ADAPTERS,
  STUB_STATUS,
} from './adapters';
export type {
  SafeAdaptersResult,
  SafeStatusResult,
} from './adapters';
