/**
 * rx-policy-station · backend/modules/audit/jsonld
 *
 * 生成自检用的 JSON-LD 审计包（飞检 / 医保对账场景）：
 *  - 顶层 @context = schema.org/MedicalGuideline + rxps 自定义 vocab
 *  - 包含：rule_definition / rule_version / signoff_ticket / audit_event
 *  - SHA-256 锚定：bundle_manifest_sha256 = SHA-256(canonicalize(@graph))
 *  - 文档级 signature = HMAC-SHA256(bundle_manifest_sha256, AUDIT_HMAC_SECRET)
 *
 * 设计取舍：
 *  - 借鉴 schema.org/MedicalGuideline 词汇（与国内外医学知识图谱术语对齐）
 *  - 不引用外部 vocab 文件（避免离线 / 防火墙环境无法解析）——所有 @context 都是字符串 URI 占位
 *  - canonicalize 使用与 shared/dsl/canonicalize 相同的字典序排序 + 剔除空字段策略
 *    保证同一数据多次导出 → 同一 SHA-256 → 同一签名（不可变）
 */
import { canonicalizeToString, sha256Hex } from '@rxps/shared';
import { createHmac } from 'node:crypto';

export const RXPS_JSONLD_CONTEXT_V1 = {
  '@vocab': 'https://schema.org/',
  MedicalGuideline: 'schema:MedicalGuideline',
  MedicalCondition: 'schema:MedicalCondition',
  Drug: 'schema:Drug',
  /** rxps 自定义词汇（保留命名空间，避免与 schema.org 冲突） */
  rxps: 'https://rxps.example.com/vocab#',
  rule_definition: 'rxps:rule_definition',
  rule_version: 'rxps:rule_version',
  signoff_ticket: 'rxps:signoff_ticket',
  audit_event: 'rxps:audit_event',
  version_hash: 'rxps:version_hash',
  content_address: 'rxps:content_address',
  payload_sha256: 'rxps:payload_sha256',
  prev_hash: 'rxps:prev_hash',
  signature: 'rxps:signature',
  state: 'rxps:state',
  verdict: 'rxps:verdict',
  category: 'rxps:category',
  severity: 'rxps:severity',
  target_codes: 'rxps:target_codes',
  target_departments: 'rxps:target_departments',
};

export interface JsonLdNode<T = unknown> {
  '@id': string;
  '@type': string;
  [k: string]: unknown;
}

export interface JsonLdAuditBundle {
  '@context': typeof RXPS_JSONLD_CONTEXT_V1;
  '@type': 'MedicalGuideline' | 'rxps:audit_bundle';
  '@id': string; // bundle URI
  generated_at: string; // ISO timestamp
  generator: string;
  /** 锚定整个 @graph 内容的 SHA-256（manifest hash） */
  bundle_manifest_sha256: string;
  /** 对 bundle_manifest_sha256 的 HMAC 签名（用于自检） */
  bundle_signature: string;
  /** 范围元数据 */
  range: {
    from_ts: string | null;
    to_ts: string | null;
    rule_ids: string[];
    range_total: number;
    total_in_db: number;
  };
  /** 主图：所有被纳入审计包的业务节点 */
  '@graph': unknown[];
}

function getSecret(): string {
  return process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret';
}

function hmacSha256Hex(key: string, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

/**
 * 把任意节点数组打包成 JSON-LD 文档（含 manifest SHA-256 + 签名）。
 * - 自动剔除每个节点的 `id` 字段（改用 @id 表达）
 * - canonicalize 后整体取 SHA-256 作为 manifest hash
 * - 签名 = HMAC-SHA256(manifest_hash, secret)
 *
 * 注意：构建 bundle 时必须**不**包含 bundle_manifest_sha256 与 bundle_signature
 *       自身（否则 hash 包含自身 → 鸡生蛋）；这两个字段在 manifest 计算完成后追加。
 */
export function buildJsonLdBundle<T extends { id?: string | number; [k: string]: unknown }>(
  nodes: T[],
  meta: {
    range: JsonLdAuditBundle['range'];
    bundle_id?: string;
  },
): JsonLdAuditBundle {
  const graph: unknown[] = nodes.map((n) => {
    const { id, ...rest } = n;
    return {
      '@id': typeof id === 'string' || typeof id === 'number' ? String(id) : `_:n${Math.random().toString(36).slice(2, 10)}`,
      ...rest,
    };
  });

  // 1) 先算 manifest hash（不含 manifest 字段本身）
  const manifest = {
    '@context': RXPS_JSONLD_CONTEXT_V1,
    '@type': 'rxps:audit_bundle' as const,
    '@id': meta.bundle_id ?? `urn:rxps:audit_bundle:${Date.now()}`,
    generated_at: new Date().toISOString(),
    generator: 'rx-policy-station/0.1.0',
    range: meta.range,
    '@graph': graph,
  };
  const manifestSha = sha256Hex(canonicalizeToString(manifest));
  const sig = hmacSha256Hex(getSecret(), manifestSha);

  // 2) 包装为顶层 @type=MedicalGuideline 的自检文档
  return {
    '@context': RXPS_JSONLD_CONTEXT_V1,
    '@type': 'MedicalGuideline',
    '@id': manifest['@id'],
    generated_at: manifest.generated_at,
    generator: manifest.generator,
    bundle_manifest_sha256: manifestSha,
    bundle_signature: sig,
    range: meta.range,
    '@graph': graph,
  };
}

/**
 * 校验一个 bundle 是否自洽：
 *  1) 重算 @graph 的 SHA-256，与 bundle_manifest_sha256 比对
 *  2) 重算 HMAC 签名，与 bundle_signature 比对
 *  3) 校验每个 audit_event 的 prev_hash 链在 bundle 内部自洽
 *
 * 返回 {ok, errors[]} —— 不抛错。
 */
export function verifyJsonLdBundle(bundle: JsonLdAuditBundle): { ok: boolean; errors: string[] } {
  const errors: string[] = [];

  // 1) 重算 manifest hash
  const expected = {
    '@context': bundle['@context'],
    '@type': 'rxps:audit_bundle' as const,
    '@id': bundle['@id'],
    generated_at: bundle.generated_at,
    generator: bundle.generator,
    range: bundle.range,
    '@graph': bundle['@graph'],
  };
  const expectedSha = sha256Hex(canonicalizeToString(expected));
  if (expectedSha !== bundle.bundle_manifest_sha256) {
    errors.push(
      `manifest_sha256 mismatch: expected ${expectedSha}, got ${bundle.bundle_manifest_sha256}`,
    );
  }

  // 2) 验证签名
  const expectedSig = hmacSha256Hex(getSecret(), bundle.bundle_manifest_sha256);
  if (expectedSig !== bundle.bundle_signature) {
    errors.push('bundle_signature mismatch: payload tampered or wrong secret');
  }

  // 3) 校验内部 audit_event 链
  const events = (bundle['@graph'] as Array<Record<string, unknown>>).filter(
    (n) => n['@type'] === 'rxps:audit_event',
  );
  let expectedPrev: string | null = null;
  for (const e of events) {
    const prev = (e.prev_hash as string | null) ?? null;
    if (prev !== expectedPrev) {
      errors.push(
        `prev_hash mismatch at event @id=${e['@id']}: expected ${expectedPrev ?? 'null'}, got ${prev ?? 'null'}`,
      );
      break;
    }
    expectedPrev = (e.payload_sha256 as string | null) ?? null;
  }

  return { ok: errors.length === 0, errors };
}
