/**
 * rx-policy-station · backend/modules/adapter · types
 *
 * 适配器域类型（与 001_init.sql 中 adapter_registration 对齐）：
 *   - protocol: fhir | proprietary | hl7v2 | webhook
 *   - status:   online | degraded | offline | disabled
 *   - credentials_ref 仅存路径/URI（.env / vault），不存明文
 */

/** 协议枚举（与 SQL adapter_protocol enum 对齐） */
export type AdapterProtocol = 'fhir' | 'proprietary' | 'hl7v2' | 'webhook';

/** 状态枚举（与 SQL adapter_status enum 对齐；衍生状态由 status.ts 聚合） */
export type AdapterStatus = 'online' | 'degraded' | 'offline' | 'disabled';

/** 心跳 → 状态聚合阈值（毫秒） */
export const HEARTBEAT_THRESHOLDS_MS = {
  /** 心跳 ≤ 5 分钟 → online */
  ONLINE: 5 * 60_000,
  /** 心跳 5–30 分钟 → degraded */
  DEGRADED: 30 * 60_000,
  /** 心跳 > 30 分钟 → offline */
} as const;

/** 数据库行投影 */
export interface AdapterRow {
  id: string;
  vendor: string;
  protocol: AdapterProtocol;
  endpoint: string;
  credentials_ref: string | null;
  last_heartbeat: string | null;
  last_pulled_version: string | null;
  status: AdapterStatus;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

/** REST 注册入参 */
export interface RegisterAdapterInput {
  vendor: string;
  protocol: AdapterProtocol;
  endpoint: string;
  /** 可选；存路径/URI（与 .env 解耦），绝不存明文 */
  credentials_ref?: string | null;
  enabled?: boolean;
}

/** 心跳入参 */
export interface HeartbeatInput {
  /** 适配器本次拉取的 version_hash（可选） */
  last_pulled_version?: string | null;
  /** 适配器声明的运行态元数据（可选，写入 audit_event.payload） */
  meta?: Record<string, unknown>;
}

/** 状态面板聚合输出 */
export interface AdapterStatusSummary {
  total: number;
  online: number;
  degraded: number;
  offline: number;
  disabled: number;
  /** 当前 active 规则集中，未被任一 online 适配器成功拉取的规则数 */
  unpushed_rules: number;
  by_protocol: Record<AdapterProtocol, number>;
  generated_at: string;
}

/** REST 列表查询结果 */
export interface ListAdapterFilters {
  protocol?: AdapterProtocol;
  status?: AdapterStatus;
  enabled?: boolean;
}