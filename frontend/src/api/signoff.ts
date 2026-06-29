/**
 * Signoff API — wraps /v1/signoff/* and /v1/workflow/preflight endpoints.
 *
 * Backend contract (see backend/src/modules/workflow/signoff.ts and preflight.ts):
 *   GET  /v1/signoff/tickets?state=pending|approved|rejected|forced_retired
 *   GET  /v1/signoff/tickets/:id
 *   POST /v1/signoff/tickets/:id/approve    { reason?, signature: { employee_id, password, ts } }
 *   POST /v1/signoff/tickets/:id/reject     { reason, signature }
 *   POST /v1/signoff/tickets/:id/force-retire { reason, signature }   // info role only
 *   POST /v1/workflow/preflight              { version_hash, llm_provider? } → PreflightHints
 *
 * The frontend degrades gracefully when the backend is offline: it returns
 * stub data so the signoff UI remains demonstrable.
 */
import { apiRequest, ApiError } from './client';
import type {
  PreflightHints as PreflightHintsData,
} from '../components/PreflightHints';
import { preflightByVersionHash } from './preflight';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SignoffTicketState =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'forced_retired';

export const SIGNOFF_TICKET_STATES: SignoffTicketState[] = [
  'pending',
  'approved',
  'rejected',
  'forced_retired',
];

export const SIGNOFF_STATE_LABEL: Record<SignoffTicketState, string> = {
  pending: '待签',
  approved: '已通过',
  rejected: '已驳回',
  forced_retired: '已强制下线',
};

export interface SignoffSignatureInput {
  /** 工号 */
  employee_id: string;
  /** 密码 stub（演示用）— 真实接入时由后端校验 */
  password: string;
  /** 客户端 ISO timestamp；后端用 ts 校时 */
  ts: string;
}

export interface SignoffTicket {
  /** Ticket id (uuid / ulid / 短 hash 都可) */
  id: string;
  version_id: string;
  version_hash: string;
  rule_id: string;
  rule_name: string;
  rule_category: string;
  rule_severity: 'pass' | 'info' | 'warn' | 'block' | string;
  /** 提交人 (clinical pharmacist 工号) */
  requester: string;
  /** 规则作者 (may differ from requester) */
  author: string | null;
  state: SignoffTicketState;
  created_at: string;
  signed_at: string | null;
  /** 签核人 / 驳回人 / 强制下线人 — 多状态时为最后操作者 */
  signer: string | null;
  reason: string | null;
  /** 简短的变更摘要（commit message） */
  message: string | null;
  /** 关联的规则 hash 短码（用于 UI 渲染） */
  short_version_hash: string;
  /** 该 ticket 的预审数据（task 23）— 可选 */
  preflight?: PreflightHintsData | null;
}

export interface ListTicketsQuery {
  state?: SignoffTicketState;
  rule_id?: string;
  limit?: number;
  offset?: number;
}

export interface ListTicketsResponse {
  items: SignoffTicket[];
  total: number;
  limit: number;
  offset: number;
}

export interface ApproveTicketInput {
  reason?: string;
  signature: SignoffSignatureInput;
}

export interface RejectTicketInput {
  reason: string;
  signature: SignoffSignatureInput;
}

export interface ForceRetireTicketInput {
  reason: string;
  signature: SignoffSignatureInput;
}

export interface SignoffActionResult {
  ticket_id: string;
  new_state: SignoffTicketState;
  /** 后端签发的 audit_event id，用于审计回放 */
  audit_event_id: string;
  /** 触发的工作流转换描述 (e.g. "testing → active") */
  workflow_transition: string;
  signed_at: string;
  /** 当后端离线 / 不可达时为 true —— UI 应提示"已使用本地降级响应" */
  degraded: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function compactQuery(q: ListTicketsQuery | undefined): Record<string, string | number | undefined> {
  if (!q) return {};
  const out: Record<string, string | number | undefined> = {};
  if (q.state) out.state = q.state;
  if (q.rule_id) out.rule_id = q.rule_id;
  if (q.limit !== undefined) out.limit = q.limit;
  if (q.offset !== undefined) out.offset = q.offset;
  return out;
}

function shortHash(hash: string | null | undefined): string {
  if (!hash) return '';
  return hash.length <= 12 ? hash : hash.slice(0, 12);
}

function makeSignatureStub(employeeId: string): SignoffSignatureInput {
  return {
    employee_id: employeeId,
    password: 'stub-password',
    ts: new Date().toISOString(),
  };
}

export { makeSignatureStub, shortHash };

// ---------------------------------------------------------------------------
// Stub data (used when backend is unreachable, like the version-tree pattern)
// ---------------------------------------------------------------------------

const SAMPLE_RULE_NAMES = [
  '肝功能不全慎用头孢哌酮',
  '肾功能不全者阿米卡星剂量上限',
  '青霉素过敏者禁用阿莫西林',
  '孕妇禁用利巴韦林',
  '儿童禁用喹诺酮类',
  '头孢哌酮钠溶媒配伍禁忌',
  '医保限制级抗菌药专项提示',
  '万古霉素谷浓度监测',
];

const SAMPLE_AUTHORS = ['pharm-001', 'pharm-002', 'pharm-003', 'pharm-004'];

function stubTicket(args: {
  id: string;
  state: SignoffTicketState;
  version_hash: string;
  rule_id: string;
  rule_name: string;
  rule_category: string;
  rule_severity: string;
  requester: string;
  author: string;
  created_offset_min: number;
  signed_offset_min?: number;
  signer?: string | null;
  reason?: string | null;
  message?: string | null;
}): SignoffTicket {
  const base = Date.parse('2026-06-20T08:00:00Z');
  return {
    id: args.id,
    version_id: `v-${args.id}`,
    version_hash: args.version_hash,
    short_version_hash: shortHash(args.version_hash),
    rule_id: args.rule_id,
    rule_name: args.rule_name,
    rule_category: args.rule_category,
    rule_severity: args.rule_severity,
    requester: args.requester,
    author: args.author,
    state: args.state,
    created_at: new Date(base + args.created_offset_min * 60_000).toISOString(),
    signed_at:
      args.signed_offset_min !== undefined
        ? new Date(base + args.signed_offset_min * 60_000).toISOString()
        : null,
    signer: args.signer ?? null,
    reason: args.reason ?? null,
    message: args.message ?? null,
  };
}

function stubList(state: SignoffTicketState): ListTicketsResponse {
  const items: SignoffTicket[] = [];
  if (state === 'pending') {
    items.push(
      stubTicket({
        id: 'TKT-0001',
        state: 'pending',
        version_hash: 'R0001-v0003-eeee-ffff-000000000003',
        rule_id: 'R0001',
        rule_name: SAMPLE_RULE_NAMES[0],
        rule_category: 'special_population',
        rule_severity: 'block',
        requester: SAMPLE_AUTHORS[0],
        author: SAMPLE_AUTHORS[0],
        created_offset_min: 30,
        message: '肝功能 C 期患者禁用头孢哌酮 — 走签核流程',
      }),
      stubTicket({
        id: 'TKT-0002',
        state: 'pending',
        version_hash: 'R0007-v0002-aaaa-bbbb-000000000002',
        rule_id: 'R0007',
        rule_name: SAMPLE_RULE_NAMES[1],
        rule_category: 'dose_ceiling',
        rule_severity: 'warn',
        requester: SAMPLE_AUTHORS[1],
        author: SAMPLE_AUTHORS[2],
        created_offset_min: 95,
        message: '阿米卡星 CrCl < 30 时剂量上限 0.4g → 0.6g',
      }),
      stubTicket({
        id: 'TKT-0003',
        state: 'pending',
        version_hash: 'R0012-v0001-cccc-dddd-000000000001',
        rule_id: 'R0012',
        rule_name: SAMPLE_RULE_NAMES[2],
        rule_category: 'antimicrobial_tier',
        rule_severity: 'block',
        requester: SAMPLE_AUTHORS[2],
        author: SAMPLE_AUTHORS[2],
        created_offset_min: 180,
        message: '青霉素过敏提示扩展到 ATC J01C 全组',
      }),
    );
  } else if (state === 'approved') {
    items.push(
      stubTicket({
        id: 'TKT-9001',
        state: 'approved',
        version_hash: 'R0002-v0005-1111-2222-000000000005',
        rule_id: 'R0002',
        rule_name: SAMPLE_RULE_NAMES[3],
        rule_category: 'special_population',
        rule_severity: 'block',
        requester: SAMPLE_AUTHORS[0],
        author: SAMPLE_AUTHORS[0],
        created_offset_min: 1440,
        signed_offset_min: 1500,
        signer: 'pharm-chief-001',
        reason: '说明书 black box warning 一致；签核通过',
        message: '孕妇禁用利巴韦林（说明书一致）',
      }),
      stubTicket({
        id: 'TKT-9002',
        state: 'approved',
        version_hash: 'R0004-v0002-3333-4444-000000000002',
        rule_id: 'R0004',
        rule_name: SAMPLE_RULE_NAMES[4],
        rule_category: 'special_population',
        rule_severity: 'warn',
        requester: SAMPLE_AUTHORS[1],
        author: SAMPLE_AUTHORS[1],
        created_offset_min: 2880,
        signed_offset_min: 2940,
        signer: 'pharm-chief-002',
        reason: '18 岁以下禁用喹诺酮 — 与说明书一致',
        message: '儿童禁用喹诺酮类（说明书一致）',
      }),
    );
  } else if (state === 'rejected') {
    items.push(
      stubTicket({
        id: 'TKT-8001',
        state: 'rejected',
        version_hash: 'R0005-v0003-5555-6666-000000000003',
        rule_id: 'R0005',
        rule_name: SAMPLE_RULE_NAMES[5],
        rule_category: 'solvent_compat',
        rule_severity: 'warn',
        requester: SAMPLE_AUTHORS[2],
        author: SAMPLE_AUTHORS[2],
        created_offset_min: 4320,
        signed_offset_min: 4380,
        signer: 'pharm-chief-001',
        reason: '知识库版本过期 — v1.2 已下线，请使用 v1.4.2 后重新提交',
        message: '头孢哌酮钠溶媒配伍禁忌（KB 过时）',
      }),
    );
  } else if (state === 'forced_retired') {
    items.push(
      stubTicket({
        id: 'TKT-7001',
        state: 'forced_retired',
        version_hash: 'R0009-v0007-7777-8888-000000000007',
        rule_id: 'R0009',
        rule_name: SAMPLE_RULE_NAMES[6],
        rule_category: 'insurance_restriction',
        rule_severity: 'warn',
        requester: SAMPLE_AUTHORS[0],
        author: SAMPLE_AUTHORS[3],
        created_offset_min: 7200,
        signed_offset_min: 7260,
        signer: 'info-dept-001',
        reason: '医保目录调整，规则失效；强制下线后归档审计',
        message: '医保限制级抗菌药专项提示（旧目录已废止）',
      }),
    );
  }

  return { items, total: items.length, limit: 50, offset: 0 };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function listTickets(
  query: ListTicketsQuery = {},
): Promise<ListTicketsResponse> {
  return apiRequest<ListTicketsResponse>('/signoff/tickets', {
    query: compactQuery(query),
  });
}

export async function getTicket(id: string): Promise<SignoffTicket> {
  return apiRequest<SignoffTicket>(`/signoff/tickets/${encodeURIComponent(id)}`);
}

export async function approveTicket(
  id: string,
  input: ApproveTicketInput,
): Promise<SignoffActionResult> {
  return apiRequest<SignoffActionResult>(`/signoff/tickets/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: input,
  });
}

export async function rejectTicket(
  id: string,
  input: RejectTicketInput,
): Promise<SignoffActionResult> {
  return apiRequest<SignoffActionResult>(`/signoff/tickets/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    body: input,
  });
}

export async function forceRetireTicket(
  id: string,
  input: ForceRetireTicketInput,
): Promise<SignoffActionResult> {
  return apiRequest<SignoffActionResult>(
    `/signoff/tickets/${encodeURIComponent(id)}/force-retire`,
    { method: 'POST', body: input },
  );
}

// ---------------------------------------------------------------------------
// Safe wrappers (degrade to stubs when backend offline)
// ---------------------------------------------------------------------------

export interface SafeListResult {
  items: SignoffTicket[];
  total: number;
  degraded: boolean;
  error?: string;
}

export async function safeListTickets(
  query: ListTicketsQuery = {},
): Promise<SafeListResult> {
  try {
    const resp = await listTickets(query);
    return { items: resp.items, total: resp.total, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      const state = query.state ?? 'pending';
      const stub = stubList(state);
      return { items: stub.items, total: stub.total, degraded: true };
    }
    throw err;
  }
}

export interface SafeActionResult {
  result: SignoffActionResult;
  degraded: boolean;
}

function stubActionResult(
  ticketId: string,
  newState: SignoffTicketState,
): SignoffActionResult {
  return {
    ticket_id: ticketId,
    new_state: newState,
    audit_event_id: `${ticketId}-audit-stub-${Date.now()}`,
    workflow_transition:
      newState === 'approved'
        ? 'testing → active'
        : newState === 'rejected'
        ? 'testing → draft'
        : 'active → retired',
    signed_at: new Date().toISOString(),
    degraded: true,
  };
}

export async function safeApprove(
  id: string,
  input: ApproveTicketInput,
): Promise<SafeActionResult> {
  try {
    const result = await approveTicket(id, input);
    return { result, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { result: stubActionResult(id, 'approved'), degraded: true };
    }
    throw err;
  }
}

export async function safeReject(
  id: string,
  input: RejectTicketInput,
): Promise<SafeActionResult> {
  try {
    const result = await rejectTicket(id, input);
    return { result, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { result: stubActionResult(id, 'rejected'), degraded: true };
    }
    throw err;
  }
}

export async function safeForceRetire(
  id: string,
  input: ForceRetireTicketInput,
): Promise<SafeActionResult> {
  try {
    const result = await forceRetireTicket(id, input);
    return { result, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { result: stubActionResult(id, 'forced_retired'), degraded: true };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Preflight wrapper for signoff page (re-exported for convenience)
// ---------------------------------------------------------------------------

export async function fetchPreflightForTicket(
  ticket: SignoffTicket,
): Promise<{ hints: PreflightHintsData | null; degraded: boolean; error?: string }> {
  try {
    const hints = await preflightByVersionHash(ticket.version_hash);
    return { hints, degraded: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      return { hints: null, degraded: true };
    }
    return {
      hints: null,
      degraded: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export { stubList as stubTicketsFor };
