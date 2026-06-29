/**
 * rx-policy-station · backend/modules/knowledge · adapter
 *
 * 外部知识库读取适配器：
 *  - fetchDrugMeta(source, code) → DrugMeta | null
 *  - fetchCompat(source, codeA, codeB) → CompatEntry[] (一对多，因同一对药品可能有多种 level 提示)
 *  - listAll(source) → DrugMeta[]（供规则预审 / 配置台使用）
 *  - 内置 24h TTL 内存缓存（key = source + payload path）
 *  - 文件读取失败 / JSON 解析失败 → KnowledgeError
 *  - 真实接入可在此层替换为 fetch(...)；接口契约保持不变
 */

import fs from 'node:fs';
import { getSource } from './sources';
import {
  KnowledgeError,
  type CompatEntry,
  type DrugMeta,
  type KnowledgeSource,
  type SampleFileShape,
  type NationalSampleShape,
} from './types';

/* ============================================================
 * 24h TTL 内存缓存
 * ============================================================ */
interface CacheEntry<T> {
  value: T;
  loaded_at: number;
}
const TTL_MS = 24 * 60 * 60 * 1000;
const DRUG_CACHE = new Map<KnowledgeSource, CacheEntry<DrugMeta[]>>();
const COMPAT_CACHE = new Map<KnowledgeSource, CacheEntry<CompatEntry[]>>();

/** 测试 / 配置可清除缓存 */
export function clearKnowledgeCache(): void {
  DRUG_CACHE.clear();
  COMPAT_CACHE.clear();
}

/** 读取并解析 sample.json（命中缓存 → 直返） */
function loadSample(source: KnowledgeSource): {
  drugs: DrugMeta[];
  compat: CompatEntry[];
} {
  const desc = getSource(source);

  const cachedDrugs = DRUG_CACHE.get(source);
  const cachedCompat = COMPAT_CACHE.get(source);
  if (
    cachedDrugs &&
    cachedCompat &&
    Date.now() - cachedDrugs.loaded_at < TTL_MS &&
    Date.now() - cachedCompat.loaded_at < TTL_MS
  ) {
    return { drugs: cachedDrugs.value, compat: cachedCompat.value };
  }

  if (!fs.existsSync(desc.dataPath)) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_NOT_FOUND',
      `knowledge sample file not found: ${desc.dataPath}`,
      { source, detail: { dataPath: desc.dataPath } },
    );
  }

  let raw: string;
  try {
    raw = fs.readFileSync(desc.dataPath, 'utf8');
  } catch (e: any) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_INTERNAL',
      `failed to read ${desc.dataPath}: ${e?.message ?? e}`,
      { source, cause: e },
    );
  }

  let parsed: SampleFileShape | NationalSampleShape;
  try {
    parsed = JSON.parse(raw) as SampleFileShape | NationalSampleShape;
  } catch (e: any) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_PAYLOAD_INVALID',
      `failed to parse ${desc.dataPath}: ${e?.message ?? e}`,
      { source, cause: e },
    );
  }

  if (!parsed || !Array.isArray((parsed as any).drugs)) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_PAYLOAD_INVALID',
      `invalid sample.json shape: missing 'drugs' array`,
      { source },
    );
  }

  const drugs = desc.parser.parseDrugs((parsed as SampleFileShape).drugs);
  const compat = desc.parser.parseCompat((parsed as SampleFileShape).compat);
  DRUG_CACHE.set(source, { value: drugs, loaded_at: Date.now() });
  COMPAT_CACHE.set(source, { value: compat, loaded_at: Date.now() });
  return { drugs, compat };
}

/* ============================================================
 * 公开 API
 * ============================================================ */

/** 取某个 source 下某 drug_code 的元数据；不存在返回 null */
export async function fetchDrugMeta(
  source: KnowledgeSource,
  code: string,
): Promise<DrugMeta | null> {
  if (!code || typeof code !== 'string') {
    throw new KnowledgeError(
      'KNOWN_SOURCE_PAYLOAD_INVALID',
      `drug code must be a non-empty string`,
      { source, detail: { code } },
    );
  }
  const { drugs } = loadSample(source);
  const hit = drugs.find((d) => d.drug_code === code);
  return hit ?? null;
}

/** 取某个 source 下某 drug_code 的所有 compat 配伍条目（以 code_a 或 code_b 任一匹配） */
export async function fetchCompat(
  source: KnowledgeSource,
  codeA: string,
  codeB: string,
): Promise<CompatEntry[]> {
  if (!codeA || !codeB) {
    throw new KnowledgeError(
      'KNOWN_SOURCE_PAYLOAD_INVALID',
      `compat lookup requires both codeA and codeB`,
      { source, detail: { codeA, codeB } },
    );
  }
  const { compat } = loadSample(source);
  // 匹配对称：code_a=A & code_b=B 或 code_a=B & code_b=A
  return compat.filter(
    (c) =>
      (c.code_a === codeA && c.code_b === codeB) ||
      (c.code_a === codeB && c.code_b === codeA),
  );
}

/** 列出某 source 的全部 DrugMeta（供规则预审 / 配置台使用） */
export async function listAllDrugs(source: KnowledgeSource): Promise<DrugMeta[]> {
  const { drugs } = loadSample(source);
  return drugs;
}

/** 列出某 source 的全部 CompatEntry（debug / 配置台使用） */
export async function listAllCompat(source: KnowledgeSource): Promise<CompatEntry[]> {
  const { compat } = loadSample(source);
  return compat;
}
