/**
 * rx-policy-station · backend/modules/adapter · plugins/base
 *
 * 适配器插件抽象：把 FHIR / 厂商专有协议 / HL7v2 / webhook 等下游适配器
 * 的「编解码 + 评估入口」收敛到统一接口，便于 mock-adapter 复用同一套 backend API。
 *
 * 设计要点：
 *   - AdapterPlugin 描述协议元数据 + 协议特定的 encode/decode
 *   - evaluate(): 在 mock-adapter 端调用 backend /v1/rules/active → 拉取规则集后，本地求值
 *   - loader.ts 自动扫描 plugins/*.ts 加载；新协议只需在本目录新增 *.ts 文件并导出 AdapterPlugin
 */

import type { AdapterProtocol } from '../types';

/** 统一医嘱上下文（mock-adapter 内部 / backend 之间流转，与 spec.md §3 数据契约对齐） */
export interface PrescriptionOrder {
  patient_hash: string;
  drug_code: string;
  dose_value?: number;
  dose_unit?: string;
  department_code: string;
  prescriber_id?: string;
  /** 患者临床属性（由 FHIR Patient / proprietary 适配器归一化到此处） */
  patient?: {
    age?: number;
    weight_kg?: number;
    sex?: 'male' | 'female';
    pregnancy?: boolean;
    trimester?: 1 | 2 | 3;
    renal_function?: 'normal' | 'mild' | 'moderate' | 'severe';
    hepatic_function?: 'A' | 'B' | 'C';
    serum_creatinine_mg_dl?: number;
    allergy?: Array<{ drug_code?: string; atc_prefix?: string; reaction?: string }>;
    history?: Array<{ code: string; name?: string }>;
  };
  /** 给药途径（po / iv / im / sc） */
  route?: string;
  /** 给药频次（每日次数） */
  frequency_per_day?: number;
}

/** 规则命中（来自 backend /v1/rules/active 求值结果） */
export interface RuleHit {
  version_hash: string;
  rule_id: string;
  rule_name?: string;
  category?: string;
  severity: 'block' | 'warn' | 'info' | 'pass';
  verdict: 'block' | 'warn' | 'info' | 'pass';
  reason?: string;
  message?: string;
}

/** 评估回执（与 FHIR OperationOutcome / proprietary 协议对齐） */
export interface PrescriptionEvalResult {
  prescription_id: string;
  protocol: AdapterProtocol;
  accepted: boolean;
  verdict: 'block' | 'warn' | 'info' | 'pass';
  hits: RuleHit[];
  reason?: string;
  ts: string;
  /** 求值时延（毫秒） */
  elapsed_ms: number;
}

/** AdapterPlugin 接口 */
export interface AdapterPlugin {
  /** 协议标识（与 SQL adapter_protocol enum 对齐） */
  readonly protocol: AdapterProtocol;
  /** 协议名称（人读） */
  readonly name: string;
  /** 把入站 HTTP body 归一化为 PrescriptionOrder */
  decode(rawBody: unknown, contentType: string | undefined): PrescriptionOrder;
  /** 把 PrescriptionEvalResult 序列化为协议特定的回执 */
  encode(result: PrescriptionEvalResult): { body: unknown; contentType: string };
  /** 协议路径前缀（mock-adapter 用作路由分派） */
  readonly routePrefix: string;
}

/** 插件注册表（按 protocol 索引） */
export class AdapterPluginRegistry {
  private readonly map = new Map<AdapterProtocol, AdapterPlugin>();

  register(plugin: AdapterPlugin): void {
    if (this.map.has(plugin.protocol)) {
      throw new Error(`plugin for protocol ${plugin.protocol} already registered`);
    }
    this.map.set(plugin.protocol, plugin);
  }

  get(protocol: AdapterProtocol): AdapterPlugin | undefined {
    return this.map.get(protocol);
  }

  list(): AdapterPlugin[] {
    return Array.from(this.map.values());
  }

  has(protocol: AdapterProtocol): boolean {
    return this.map.has(protocol);
  }
}

/** 顶层默认注册表（loader.ts 初始化时填充） */
export const defaultRegistry = new AdapterPluginRegistry();