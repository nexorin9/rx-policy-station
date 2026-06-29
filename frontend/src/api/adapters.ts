/**
 * rx-policy-station · frontend/api/adapters
 *
 * 适配器 REST 封装（任务 36）。
 *
 * 对应后端（backend/src/routes/adapter.ts）：
 *   GET    /v1/adapters                  → listAdapters()
 *   POST   /v1/adapters                  → registerAdapter()
 *   GET    /v1/adapters/:id              → getAdapter()
 *   DELETE /v1/adapters/:id              → deleteAdapter()
 *   POST   /v1/adapters/:id/heartbeat    → heartbeatAdapter()
 *   POST   /v1/adapters/:id/enable       → setAdapterEnabled()
 *   GET    /v1/adapters/status           → getAdapterStatus()
 *
 * 所有写操作附带 `actor`（取自 AuthProvider 工号），便于审计溯源。
 * `safe*` 模式用于后端不可达时返回 degraded 占位，避免页面崩溃。
 */

import { apiRequest } from './client';
import type {
  Adapter,
  AdapterProtocol,
  AdapterStatus,
  AdapterStatusSummary,
  EnableAdapterInput,
  GetAdapterResponse,
  HeartbeatInput,
  ListAdaptersQuery,
  ListAdaptersResponse,
  RegisterAdapterInput,
} from '../types/adapter';

export interface SafeAdaptersResult {
  adapters: Adapter[];
  degraded: boolean;
  error?: string;
}

export interface SafeStatusResult {
  status: AdapterStatusSummary | null;
  degraded: boolean;
  error?: string;
}

/**
 * GET /v1/adapters — 可按 protocol / enabled 过滤。
 */
export async function listAdapters(query: ListAdaptersQuery = {}): Promise<Adapter[]> {
  const compact: Record<string, string | boolean | undefined> = {};
  if (query.protocol) compact.protocol = query.protocol;
  if (query.enabled !== undefined) compact.enabled = query.enabled;
  const res = await apiRequest<ListAdaptersResponse>('/adapters', { query: compact });
  return res.adapters ?? [];
}

/**
 * GET /v1/adapters/:id
 */
export async function getAdapter(id: string): Promise<Adapter> {
  const res = await apiRequest<GetAdapterResponse>(`/adapters/${encodeURIComponent(id)}`);
  return res.adapter;
}

/**
 * POST /v1/adapters — 注册新适配器。
 */
export async function registerAdapter(input: RegisterAdapterInput): Promise<Adapter> {
  const res = await apiRequest<GetAdapterResponse>('/adapters', {
    method: 'POST',
    body: input,
  });
  return res.adapter;
}

/**
 * DELETE /v1/adapters/:id — 注销适配器。
 */
export async function deleteAdapter(id: string, actor?: string): Promise<void> {
  await apiRequest<void>(`/adapters/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: actor ? { actor } : undefined,
  });
}

/**
 * POST /v1/adapters/:id/heartbeat — 手动触发一次心跳（信息科自测用）。
 * mock-adapter 在 30s 轮询外可调用此端点立即刷新 last_heartbeat。
 */
export async function heartbeatAdapter(id: string, input: HeartbeatInput = {}): Promise<Adapter> {
  const res = await apiRequest<GetAdapterResponse>(`/adapters/${encodeURIComponent(id)}/heartbeat`, {
    method: 'POST',
    body: input,
  });
  return res.adapter;
}

/**
 * POST /v1/adapters/:id/enable — 启用 / 停用适配器。
 */
export async function setAdapterEnabled(id: string, input: EnableAdapterInput): Promise<Adapter> {
  const res = await apiRequest<GetAdapterResponse>(`/adapters/${encodeURIComponent(id)}/enable`, {
    method: 'POST',
    body: input,
  });
  return res.adapter;
}

/**
 * GET /v1/adapters/status — 状态面板聚合（online/degraded/offline/disabled + 未下发规则数）。
 */
export async function getAdapterStatus(): Promise<AdapterStatusSummary> {
  const res = await apiRequest<{ status: AdapterStatusSummary }>('/adapters/status');
  return res.status;
}

/**
 * Safe 模式封装：后端不可达时返回 degraded 空结果，便于 AdaptersPage 仍能渲染并展示提示条。
 */
export async function safeListAdapters(query: ListAdaptersQuery = {}): Promise<SafeAdaptersResult> {
  try {
    const adapters = await listAdapters(query);
    return { adapters, degraded: false };
  } catch (e: unknown) {
    return {
      adapters: [],
      degraded: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function safeGetAdapterStatus(): Promise<SafeStatusResult> {
  try {
    const status = await getAdapterStatus();
    return { status, degraded: false };
  } catch (e: unknown) {
    return {
      status: null,
      degraded: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** 演示用 stub — 后端不可达时 UI 仍能展示完整交互与告警形态。 */
export const STUB_ADAPTERS: Adapter[] = [
  {
    id: 'ADP-0001',
    vendor: 'his-east-1',
    protocol: 'fhir',
    endpoint: 'http://his-east-1.local:4011/fhir/MedicationRequest',
    credentials_ref: 'vault://his-east-1/token',
    last_heartbeat: new Date(Date.now() - 90_000).toISOString(),
    last_pulled_version: 'f1e7b9...c83a',
    status: 'online',
    derived_status: 'online',
    enabled: true,
    created_at: '2026-01-08T00:00:00Z',
    updated_at: '2026-06-01T03:00:00Z',
  },
  {
    id: 'ADP-0002',
    vendor: 'his-west-2',
    protocol: 'proprietary',
    endpoint: 'http://his-west-2.local:4012/proprietary/order',
    credentials_ref: 'vault://his-west-2/token',
    last_heartbeat: new Date(Date.now() - 11 * 60_000).toISOString(),
    last_pulled_version: null,
    status: 'degraded',
    derived_status: 'degraded',
    enabled: true,
    created_at: '2026-01-08T00:00:00Z',
    updated_at: '2026-06-12T05:14:00Z',
  },
  {
    id: 'ADP-0003',
    vendor: 'audit-archive',
    protocol: 'webhook',
    endpoint: 'http://audit.local:4020/hook',
    credentials_ref: null,
    last_heartbeat: null,
    last_pulled_version: null,
    status: 'offline',
    derived_status: 'offline',
    enabled: true,
    created_at: '2025-12-20T00:00:00Z',
    updated_at: '2026-05-30T08:42:00Z',
  },
  {
    id: 'ADP-0004',
    vendor: 'pilot-mock',
    protocol: 'fhir',
    endpoint: 'http://mock-adapter.local:4011/fhir/MedicationRequest',
    credentials_ref: 'vault://mock-adapter/token',
    last_heartbeat: new Date(Date.now() - 60_000).toISOString(),
    last_pulled_version: 'f1e7b9...c83a',
    status: 'online',
    derived_status: 'online',
    enabled: false,
    created_at: '2026-04-01T00:00:00Z',
    updated_at: '2026-06-20T02:00:00Z',
  },
];

export const STUB_STATUS: AdapterStatusSummary = {
  total: STUB_ADAPTERS.length,
  online: 2,
  degraded: 1,
  offline: 1,
  disabled: 0,
  unpushed_rules: 3,
  by_protocol: { fhir: 2, proprietary: 1, hl7v2: 0, webhook: 1 },
  generated_at: new Date().toISOString(),
};

/** 重新导出领域类型，便于消费方 `import { listAdapters, Adapter }`。 */
export type {
  Adapter,
  AdapterProtocol,
  AdapterStatus,
  AdapterStatusSummary,
  EnableAdapterInput,
  GetAdapterResponse,
  HeartbeatInput,
  ListAdaptersQuery,
  ListAdaptersResponse,
  RegisterAdapterInput,
};