/**
 * rx-policy-station · frontend · adapter types
 *
 * 与 backend/src/modules/adapter/types.ts 对齐：
 *   - protocol: fhir | proprietary | hl7v2 | webhook
 *   - status:   online | degraded | offline | disabled（衍生状态由 status.ts 派生）
 *
 * 前端在请求与显示之间用本文件做单一事实来源；UI 颜色徽标由 BadgeTone 派生。
 */

export type AdapterProtocol = 'fhir' | 'proprietary' | 'hl7v2' | 'webhook';

export const ADAPTER_PROTOCOLS: AdapterProtocol[] = ['fhir', 'proprietary', 'hl7v2', 'webhook'];

export const ADAPTER_PROTOCOL_LABEL: Record<AdapterProtocol, string> = {
  fhir: 'FHIR (MedicationRequest)',
  proprietary: '厂商专有协议',
  hl7v2: 'HL7 v2',
  webhook: 'Webhook',
};

/** 衍生运行态（online | degraded | offline | disabled）。 */
export type AdapterStatus = 'online' | 'degraded' | 'offline' | 'disabled';

export const ADAPTER_STATUSES: AdapterStatus[] = ['online', 'degraded', 'offline', 'disabled'];

export const ADAPTER_STATUS_LABEL: Record<AdapterStatus, string> = {
  online: '在线',
  degraded: '降级',
  offline: '离线',
  disabled: '已停用',
};

/** Adapter 行（含后端附加的 derived_status）。 */
export interface Adapter {
  id: string;
  vendor: string;
  protocol: AdapterProtocol;
  endpoint: string;
  /** 凭证引用（路径 / URI）；不存明文。 */
  credentials_ref: string | null;
  /** ISO timestamp；null 表示从未心跳过 → offline。 */
  last_heartbeat: string | null;
  /** 该 adapter 最近拉取的 rule_version.version_hash（用于未下发规则计算）。 */
  last_pulled_version: string | null;
  /** 数据库列：实际状态由后端 status.ts 在导出时通过 last_heartbeat + enabled 派生。 */
  status: AdapterStatus;
  /** 启用 / 停用标志。停用后不参与下发与拦截。 */
  enabled: boolean;
  created_at: string;
  updated_at: string;
  /** 后端派生 status（与 status 列基本一致，但保留以兼容前端旧读取）。 */
  derived_status?: AdapterStatus;
}

/** POST /v1/adapters 入参 */
export interface RegisterAdapterInput {
  vendor: string;
  protocol: AdapterProtocol;
  endpoint: string;
  credentials_ref?: string | null;
  enabled?: boolean;
  actor?: string;
}

/** POST /v1/adapters/:id/heartbeat 入参 */
export interface HeartbeatInput {
  last_pulled_version?: string | null;
  meta?: Record<string, unknown>;
  actor?: string;
}

/** POST /v1/adapters/:id/enable 入参 */
export interface EnableAdapterInput {
  enabled: boolean;
  actor?: string;
}

/** GET /v1/adapters 响应 */
export interface ListAdaptersResponse {
  adapters: Adapter[];
}

/** GET /v1/adapters/:id 响应 */
export interface GetAdapterResponse {
  adapter: Adapter;
}

/** GET /v1/adapters/status 响应 — 与后端 AdapterStatusSummary 字段一一对应 */
export interface AdapterStatusSummary {
  total: number;
  online: number;
  degraded: number;
  offline: number;
  disabled: number;
  /** 当前 active 规则集中，未被任一 online adapter last_pulled_version 命中的数量 */
  unpushed_rules: number;
  by_protocol: Record<AdapterProtocol, number>;
  generated_at: string;
}

export interface AdapterStatusResponse {
  status: AdapterStatusSummary;
}

/** GET /v1/adapters 查询参数 */
export interface ListAdaptersQuery {
  protocol?: AdapterProtocol;
  enabled?: boolean;
}