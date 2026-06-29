/**
 * rx-policy-station · backend/modules/knowledge · types
 *
 * 外部知识库域类型：meikang / datong / winning / national。
 * 知识库视为**外部数据源**，本产品**不**重做知识库内容；
 * 本模块仅提供统一读取接口 + 错误回退。
 *
 * 设计要点：
 *  - DrugMeta 为统一内部契约（normalize 自各家源的不同字段命名）
 *  - CompatEntry 配伍/相互作用条目
 *  - KnowledgeSourceError 用于错误源回退（不支持的 source / 缺失字段等）
 *  - 不使用真实 HTTP；stub 直接读 data/knowledge/<source>/sample.json
 *  - 真实接入可在不改接口的前提下替换为 fetch + 凭证注入
 */

/** 已知外部知识库源 */
export type KnowledgeSource = 'meikang' | 'datong' | 'winning' | 'national';

/** 药理分类枚举（与 DSL schema 中 drug.category 对齐） */
export type DrugCategory =
  | 'antibiotic'
  | 'antipyretic_analgesic'
  | 'antithrombotic'
  | 'cardiovascular'
  | 'antineoplastic'
  | 'antidiabetic'
  | string; // 允许扩展

/** 妊娠期分级（A/B/C/D/X） */
export type PregnancyGrade = 'A' | 'B' | 'C' | 'D' | 'X';

/** 严重等级（与 DSL verdict 对齐） */
export type SeverityGrade = 'pass' | 'info' | 'warn' | 'block';

/** 统一药物元数据（normalize 自各家源） */
export interface DrugMeta {
  drug_code: string;
  /** WHO ATC 编码（美康 / 大通 / 卫宁 必有，国家版可能为 national_code） */
  atc_code?: string;
  /** 国家版专有编码 */
  national_code?: string;
  name: string;
  category: DrugCategory;
  severity: SeverityGrade;
  default_dose_unit: string;
  default_dose_per_kg: number;
  max_single_dose: number;
  renal_adjustment?: string | null;
  hepatic_adjustment?: string | null;
  pregnancy?: PregnancyGrade | null;
  black_box?: string | null;
  /** 医保限用（卫宁 / 国家版） */
  payer_restriction?: PayerRestriction | null;
  /** 元数据版本/更新时间（卫宁 必有） */
  audit_trail?: { version: string; updated_at: string } | null;
  /** 来源 vendor，便于审计溯源 */
  source: KnowledgeSource;
}

/** 医保限用条目 */
export interface PayerRestriction {
  type: '限级' | '限病种' | '限医院级别' | '不限';
  level: string | null;
  notes: string | null;
}

/** 配伍 / 相互作用条目 */
export interface CompatEntry {
  code_a: string;
  code_b: string;
  /** code_b 对应 ATC（国家版可能缺失） */
  atc_b?: string;
  /** incompatible / major / moderate / minor */
  level: 'incompatible' | 'major' | 'moderate' | 'minor' | string;
  evidence: string;
  source_ref: string;
  source: KnowledgeSource;
}

/** 单个 source 的 sample.json 顶层结构（meikang / datong / winning） */
export interface SampleFileShape {
  vendor: string;
  version: string;
  drugs: Record<string, unknown>[];
  compat?: Record<string, unknown>[];
}

/** 国家版 sample.json 顶层结构（无 compat 字段） */
export interface NationalSampleShape {
  vendor: string;
  version: string;
  drugs: Record<string, unknown>[];
}

/** 错误码（与 Fastify 路由返回 error.code 对齐） */
export type KnowledgeErrorCode =
  | 'KNOWN_SOURCE_NOT_REGISTERED'
  | 'KNOWN_SOURCE_NOT_FOUND'
  | 'KNOWN_SOURCE_DRUG_NOT_FOUND'
  | 'KNOWN_SOURCE_COMPAT_NOT_FOUND'
  | 'KNOWN_SOURCE_PAYLOAD_INVALID'
  | 'KNOWN_SOURCE_INTERNAL';

/** 知识库领域错误（路由层转 4xx/5xx） */
export class KnowledgeError extends Error {
  readonly code: KnowledgeErrorCode;
  readonly source?: KnowledgeSource;
  readonly detail?: Record<string, unknown>;
  constructor(
    code: KnowledgeErrorCode,
    message: string,
    options: { source?: KnowledgeSource; detail?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'KnowledgeError';
    this.code = code;
    this.source = options.source;
    this.detail = options.detail;
    if (options.cause !== undefined) (this as any).cause = options.cause;
  }
}
