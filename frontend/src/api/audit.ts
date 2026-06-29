/**
 * Frontend audit API client.
 *  - POST /v1/audit/verify-chain
 *  - POST /v1/audit/export-bundle
 *  - POST /v1/audit/verify-bundle
 *  - POST /v1/audit/export-pdf (returns Blob, not JSON)
 *  - GET  /v1/audit/events        list audit_event 流（任务 37）
 *  - POST /v1/audit/replay        任意历史时点 active 规则集回放（任务 37）
 *  - GET  /v1/audit/hit-details   按 prescription_eval_id 查拦截依据（任务 37）
 */
import { apiRequest, ApiError } from './client';

export interface VerifyChainFilter {
  rule_id?: string;
  version_hash?: string;
  from_ts?: string;
  to_ts?: string;
}

export interface VerifyChainResult {
  ok: boolean;
  total: number;
  range_total: number;
  first_bad_id?: number;
  reason?: string;
  filter: VerifyChainFilter;
  action_counts: Record<string, number>;
  first_event_id?: number;
  last_event_id?: number;
}

export interface ExportBundleInput {
  from_ts?: string;
  to_ts?: string;
  rule_ids?: string[];
  version_hashes?: string[];
}

export interface JsonLdBundle {
  '@context': Record<string, unknown>;
  '@type': string;
  '@id': string;
  generated_at: string;
  generator: string;
  bundle_manifest_sha256: string;
  bundle_signature: string;
  range: {
    from_ts: string | null;
    to_ts: string | null;
    rule_ids: string[];
    range_total: number;
    total_in_db: number;
  };
  '@graph': unknown[];
}

export interface VerifyBundleResult {
  ok: boolean;
  errors: string[];
}

export async function verifyChain(filter: VerifyChainFilter = {}): Promise<VerifyChainResult> {
  return apiRequest<VerifyChainResult>('/v1/audit/verify-chain', {
    method: 'POST',
    body: filter,
  });
}

export async function exportBundle(input: ExportBundleInput = {}): Promise<JsonLdBundle> {
  return apiRequest<JsonLdBundle>('/v1/audit/export-bundle', {
    method: 'POST',
    body: input,
  });
}

export async function verifyBundle(bundle: JsonLdBundle): Promise<VerifyBundleResult> {
  return apiRequest<VerifyBundleResult>('/v1/audit/verify-bundle', {
    method: 'POST',
    body: bundle,
  });
}

export async function exportPdf(query: {
  rule_id?: string;
  from_ts?: string;
  to_ts?: string;
  generator?: string;
} = {}): Promise<Blob> {
  const url = buildPdfUrl(query);
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST' });
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : '网络请求失败', null);
  }
  if (!res.ok) {
    let payload: { error?: { message?: string } } | null = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    throw new ApiError(res.status, payload?.error?.message ?? `HTTP ${res.status}`, payload as any);
  }
  return res.blob();
}

function buildPdfUrl(query: { rule_id?: string; from_ts?: string; to_ts?: string; generator?: string }): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `/v1/audit/export-pdf?${qs}` : '/v1/audit/export-pdf';
}

export function downloadJsonLd(bundle: JsonLdBundle, filename = 'rxps-audit-bundle.json'): void {
  const json = JSON.stringify(bundle, null, 2);
  const blob = new Blob([json], { type: 'application/ld+json' });
  triggerDownload(blob, filename);
}

export function downloadPdf(blob: Blob, filename = 'rxps-audit-report.pdf'): void {
  triggerDownload(blob, filename);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}

// ---------------------------------------------------------------------------
// 任务 37：audit_event 流 + 时点回放 + 拦截依据
// ---------------------------------------------------------------------------

/** AuditAction 枚举（与 backend/src/modules/audit/append.ts AuditAction 对齐） */
export type AuditAction =
  | 'rule.version.created'
  | 'rule.version.retired'
  | 'signoff.ticket.created'
  | 'signoff.approved'
  | 'signoff.rejected'
  | 'signoff.forced_retired'
  | 'state.transition'
  | 'adapter.pushed'
  | 'adapter.heartbeat_lost'
  | 'prescription.eval'
  | 'verify.chain'
  | 'export.bundle'
  | string;

/** audit_event 单条 */
export interface AuditEvent {
  id: number;
  ts: string;
  actor: string;
  action: AuditAction;
  rule_id: string | null;
  version_hash: string | null;
  prev_hash: string | null;
  payload_sha256: string;
  signature: string;
  /** 业务 payload（best-effort 解析，原始形态可能保留） */
  payload?: Record<string, unknown> | null;
  /** 关联 prescription_eval_id（仅当 action=prescription.eval） */
  prescription_eval_id?: string | null;
}

/** 时点回放：当时 active 规则集合（每条规则带当时生效的 version） */
export interface ReplayRule {
  rule_id: string;
  rule_name: string;
  category: string;
  severity: 'block' | 'warn' | 'pass' | 'info';
  version_hash: string;
  effective_from: string;
  effective_to: string | null;
}

export interface ReplaySnapshot {
  ts: string;
  total_active: number;
  rules: ReplayRule[];
  degraded?: boolean;
}

/** 拦截依据：单条 prescription_eval_id 命中的全部规则 + payload */
export interface HitRule {
  rule_id: string;
  rule_name: string;
  category: string;
  severity: 'block' | 'warn' | 'pass' | 'info';
  version_hash: string;
  hit_at: string;
  reason: string;
  payload_sha256: string;
}

export interface HitDetails {
  prescription_eval_id: string;
  eval_at: string;
  patient_hash: string;
  drug_code: string;
  dose: string;
  department_code: string;
  verdict: 'block' | 'warn' | 'pass' | 'info';
  hits: HitRule[];
  degraded?: boolean;
}

export interface ListEventsFilter {
  rule_id?: string;
  version_hash?: string;
  from_ts?: string;
  to_ts?: string;
  action?: string;
  prescription_eval_id?: string;
  limit?: number;
  offset?: number;
}

export interface ListEventsResult {
  items: AuditEvent[];
  total: number;
  limit: number;
  offset: number;
}

export async function listEvents(filter: ListEventsFilter = {}): Promise<ListEventsResult> {
  return apiRequest<ListEventsResult>('/v1/audit/events', {
    method: 'GET',
    query: {
      rule_id: filter.rule_id,
      version_hash: filter.version_hash,
      from_ts: filter.from_ts,
      to_ts: filter.to_ts,
      action: filter.action,
      prescription_eval_id: filter.prescription_eval_id,
      limit: filter.limit,
      offset: filter.offset,
    },
  });
}

export async function replayAt(ts: string): Promise<ReplaySnapshot> {
  return apiRequest<ReplaySnapshot>('/v1/audit/replay', {
    method: 'POST',
    body: { ts },
  });
}

export async function hitDetails(prescription_eval_id: string): Promise<HitDetails> {
  return apiRequest<HitDetails>('/v1/audit/hit-details', {
    method: 'GET',
    query: { prescription_eval_id },
  });
}

// ---------------------------------------------------------------------------
// safe* variants：捕获 ApiError 降级到本地 stub（任务 37 沿用 /audit 页风格）
// ---------------------------------------------------------------------------

/** safeListEvents — 后端不可达时返回合成的 5 条 stub event（按 ts 倒序） */
export async function safeListEvents(filter: ListEventsFilter = {}): Promise<{
  result: ListEventsResult;
  degraded: boolean;
}> {
  try {
    const result = await listEvents(filter);
    return { result, degraded: false };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return {
      result: stubEvents(filter),
      degraded: true,
    };
  }
}

/** safeReplayAt — 后端不可达时返回 1 条 stub snapshot */
export async function safeReplayAt(ts: string): Promise<{
  result: ReplaySnapshot;
  degraded: boolean;
}> {
  try {
    const result = await replayAt(ts);
    return { result, degraded: false };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return {
      result: stubReplay(ts),
      degraded: true,
    };
  }
}

/** safeHitDetails — 后端不可达时返回 1 条 stub hit */
export async function safeHitDetails(prescription_eval_id: string): Promise<{
  result: HitDetails;
  degraded: boolean;
}> {
  try {
    const result = await hitDetails(prescription_eval_id);
    return { result, degraded: false };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return {
      result: stubHitDetails(prescription_eval_id),
      degraded: true,
    };
  }
}

// ---------------------------------------------------------------------------
// stub 数据生成（后端不可达降级；与 spec.md / plan.md 字段对齐）
// ---------------------------------------------------------------------------

function stubEvents(filter: ListEventsFilter): ListEventsResult {
  const now = Date.now();
  const base = (offset: number): AuditEvent => {
    const ts = new Date(now - offset * 60_000).toISOString();
    return {
      id: 1_000_000 - offset,
      ts,
      actor: offset % 3 === 0 ? 'pharm-001' : offset % 3 === 1 ? 'pharm-chief-001' : 'info-dept-001',
      action: (['signoff.approved', 'prescription.eval', 'state.transition', 'rule.version.created', 'adapter.pushed'] as AuditAction[])[
        offset % 5
      ],
      rule_id: offset % 2 === 0 ? 'R0001' : 'R0007',
      version_hash: `R00${offset % 2 === 0 ? '01' : '07'}-v000${(offset % 3) + 1}-aaaa-bbbb-${(offset + 1).toString().padStart(12, '0')}`,
      prev_hash: '0'.repeat(64),
      payload_sha256: '0'.repeat(64),
      signature: 'degraded',
      payload: { stub: true, offset },
      prescription_eval_id: offset % 4 === 1 ? `PE-STUB-${offset.toString().padStart(4, '0')}` : null,
    };
  };

  const items: AuditEvent[] = [];
  for (let i = 0; i < 5; i += 1) items.push(base(i));
  // 应用 filter 模拟（仅 rule_id 简单匹配）
  const filtered = filter.rule_id ? items.filter((it) => it.rule_id === filter.rule_id) : items;
  return {
    items: filtered,
    total: filtered.length,
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
  };
}

function stubReplay(ts: string): ReplaySnapshot {
  return {
    ts,
    total_active: 1,
    degraded: true,
    rules: [
      {
        rule_id: 'R0001',
        rule_name: '肝功能不全慎用头孢哌酮（stub）',
        category: 'special_population',
        severity: 'block',
        version_hash: 'R0001-v0001-aaaa-bbbb-000000000001',
        effective_from: '2026-01-01T00:00:00.000Z',
        effective_to: null,
      },
    ],
  };
}

function stubHitDetails(prescription_eval_id: string): HitDetails {
  return {
    prescription_eval_id,
    eval_at: '2026-06-20T08:30:00.000Z',
    patient_hash: 'STUB-PATIENT-0001',
    drug_code: 'D001',
    dose: '2g',
    department_code: 'DEPT-INFECT',
    verdict: 'block',
    degraded: true,
    hits: [
      {
        rule_id: 'R0001',
        rule_name: '肝功能不全慎用头孢哌酮（stub）',
        category: 'special_population',
        severity: 'block',
        version_hash: 'R0001-v0001-aaaa-bbbb-000000000001',
        hit_at: '2026-06-20T08:30:00.000Z',
        reason: '患者 hepatic_function=C，命中头孢哌酮禁用规则（stub）',
        payload_sha256: '0'.repeat(64),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 角色守卫：audit 页仅 audit 角色可访问（与 router.tsx RequireRole 一致）
// ---------------------------------------------------------------------------

/** 与 auth/AuthProvider 角色枚举保持一致（与 router.tsx 同步） */
export type AuditRole = 'audit' | 'info' | 'signoff' | 'clinician';

export function canAccessAuditPage(role: string | null | undefined): boolean {
  return role === 'audit';
}
