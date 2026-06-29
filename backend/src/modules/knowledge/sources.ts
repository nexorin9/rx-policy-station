/**
 * rx-policy-station · backend/modules/knowledge · sources
 *
 * 外部知识库源注册表 + 解析器：
 *  - 每个 source 一个 SampleParser，将 sample.json 形态归一到 DrugMeta[] / CompatEntry[]
 *  - getSource(source) → source descriptor（含磁盘路径与 parser）
 *  - listSources() → 全部已注册 source
 *  - 不支持的 source → 抛 KnowledgeError(KNOWN_SOURCE_NOT_REGISTERED)
 */

import path from 'node:path';
import { KnowledgeError, type KnowledgeSource, type DrugMeta, type CompatEntry } from './types';

/** 解析器：把 source 私有的 JSON 形态 → 统一内部契约 */
export interface SampleParser {
  /** vendor 标识（与 sample.json vendor 字段一致，用于校验） */
  vendor: string;
  /** 解析 drugs 列表 */
  parseDrugs(rawDrugs: Record<string, unknown>[]): DrugMeta[];
  /** 解析 compat 列表（国家版无该字段，返回 []） */
  parseCompat(rawCompat: Record<string, unknown>[] | undefined): CompatEntry[];
}

/** Source 描述符：含磁盘路径与 parser */
export interface KnowledgeSourceDescriptor {
  id: KnowledgeSource;
  vendor: string;
  /** 物理路径（默认相对 repo 根；可通过 setDataRoot 覆盖） */
  dataPath: string;
  parser: SampleParser;
  /** 显示标签（中文） */
  label: string;
}

/* ============================================================
 * meikang / datong / winning parser：字段命名一致
 * ============================================================ */
const drugFieldsParser: SampleParser = {
  vendor: 'common',
  parseDrugs(raws) {
    return raws.map((d) => {
      const o = d as Record<string, any>;
      return {
        drug_code: String(o.drug_code),
        atc_code: o.atc_code != null ? String(o.atc_code) : undefined,
        name: String(o.name ?? o.molecule ?? ''),
        category: String(o.category ?? 'unknown') as any,
        severity: (o.severity ?? 'info') as any,
        default_dose_unit: String(o.default_dose_unit ?? ''),
        default_dose_per_kg: Number(o.default_dose_per_kg ?? 0),
        max_single_dose: Number(o.max_single_dose ?? 0),
        renal_adjustment: o.renal_adjustment ?? null,
        hepatic_adjustment: o.hepatic_adjustment ?? null,
        pregnancy: (o.pregnancy ?? null) as any,
        black_box: o.black_box ?? null,
        payer_restriction: o.payer_restriction ?? null,
        audit_trail: o.audit_trail ?? null,
        source: 'meikang' as KnowledgeSource, // 下方注册时由工厂回填
      };
    });
  },
  parseCompat(raws) {
    if (!raws) return [];
    return raws.map((c) => {
      const o = c as Record<string, any>;
      return {
        code_a: String(o.code_a),
        code_b: String(o.code_b),
        atc_b: o.atc_b != null ? String(o.atc_b) : undefined,
        level: String(o.level ?? 'unknown') as any,
        evidence: String(o.evidence ?? ''),
        source_ref: String(o.source_ref ?? ''),
        source: 'meikang' as KnowledgeSource,
      };
    });
  },
};

/** 用模板 + source id 工厂产出各 vendor 的 parser */
function makeVendorParser(vendorId: KnowledgeSource): SampleParser {
  return {
    vendor: vendorId,
    parseDrugs(raws) {
      return drugFieldsParser.parseDrugs(raws).map((d) => ({ ...d, source: vendorId }));
    },
    parseCompat(raws) {
      return drugFieldsParser.parseCompat(raws).map((c) => ({ ...c, source: vendorId }));
    },
  };
}

/* ============================================================
 * national parser：分子条目用 molecule 而非 name，可能有 national_code，
 * 无 compat 字段
 * ============================================================ */
const nationalParser: SampleParser = {
  vendor: 'national',
  parseDrugs(raws) {
    return raws.map((d) => {
      const o = d as Record<string, any>;
      // national 形态无 severity / dose 等，缺失字段以合理 default 填充
      return {
        drug_code: String(o.drug_code),
        national_code: o.national_code != null ? String(o.national_code) : undefined,
        name: String(o.molecule ?? o.name ?? ''),
        category: String(o.category ?? 'unknown') as any,
        severity: 'info' as any,
        default_dose_unit: '',
        default_dose_per_kg: 0,
        max_single_dose: 0,
        renal_adjustment: null,
        hepatic_adjustment: null,
        pregnancy: null,
        black_box: null,
        payer_restriction: null,
        audit_trail: null,
        source: 'national' as KnowledgeSource,
      };
    });
  },
  parseCompat() {
    return [];
  },
};

/* ============================================================
 * Source 注册表（默认可被 setDataRoot 调整）
 * ============================================================ */

/** 默认数据根：相对 backend/src 找 rx-policy-station/data/knowledge。
 *  4 个 `..`：knowledge → modules → src → backend → rx-policy-station。
 *  真实部署建议设置环境变量 RXPS_DATA_ROOT 显式覆盖。 */
function defaultDataRoot(): string {
  return path.resolve(__dirname, '..', '..', '..', '..', 'data', 'knowledge');
}

let DATA_ROOT: string = path.resolve(process.env.RXPS_DATA_ROOT ?? defaultDataRoot());

/** 测试 / 部署时可覆盖根路径（同时刷新所有 source 的 dataPath） */
export function setDataRoot(root: string): void {
  DATA_ROOT = path.resolve(root);
  for (const id of Object.keys(REGISTRY) as KnowledgeSource[]) {
    REGISTRY[id] = {
      ...REGISTRY[id],
      dataPath: path.join(DATA_ROOT, id, 'sample.json'),
    };
  }
  // 数据根变更后旧缓存已不可信
  // 注：此处不直接 import adapter 以避免循环依赖；调用方负责 clearKnowledgeCache()
}

/** 当前数据根 */
export function getDataRoot(): string {
  return DATA_ROOT;
}

/** 注册表（descriptor 中 dataPath 在 setDataRoot 时被刷新） */
const REGISTRY: Record<KnowledgeSource, KnowledgeSourceDescriptor> = {
  meikang: {
    id: 'meikang',
    vendor: 'meikang',
    dataPath: path.join(DATA_ROOT, 'meikang', 'sample.json'),
    parser: makeVendorParser('meikang'),
    label: '美康合理用药知识库',
  },
  datong: {
    id: 'datong',
    vendor: 'datong',
    dataPath: path.join(DATA_ROOT, 'datong', 'sample.json'),
    parser: makeVendorParser('datong'),
    label: '大通合理用药知识库',
  },
  winning: {
    id: 'winning',
    vendor: 'winning',
    dataPath: path.join(DATA_ROOT, 'winning', 'sample.json'),
    parser: makeVendorParser('winning'),
    label: '卫宁合理用药知识库',
  },
  national: {
    id: 'national',
    vendor: 'national',
    dataPath: path.join(DATA_ROOT, 'national', 'sample.json'),
    parser: nationalParser,
    label: '国家版合理用药知识库',
  },
};

/** 全部已注册 source（顺序固定，便于遍历 / 列表展示） */
export function listSources(): KnowledgeSourceDescriptor[] {
  return [REGISTRY.meikang, REGISTRY.datong, REGISTRY.winning, REGISTRY.national];
}

/** 按 id 取得 source 描述符；不存在时抛 KnowledgeError */
export function getSource(id: string): KnowledgeSourceDescriptor {
  if (!Object.prototype.hasOwnProperty.call(REGISTRY, id)) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_NOT_REGISTERED',
      `knowledge source not registered: ${id}`,
      { detail: { supported: Object.keys(REGISTRY) } },
    );
  }
  return REGISTRY[id as KnowledgeSource];
}

/** 是否为已知 source */
export function isKnownSource(id: string): id is KnowledgeSource {
  return Object.prototype.hasOwnProperty.call(REGISTRY, id);
}
