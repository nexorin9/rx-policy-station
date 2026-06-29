/**
 * rx-policy-station · shared/dsl/canonicalize
 * 内容寻址的规范化层：将任意 JSON 规范为**确定性字节序**（key 排序、剔除空字段），
 * 然后 SHA-256 算出 content_address。
 *
 * 设计要点：
 *  1. **确定性** —— 同一逻辑 body 多次 canonicalize 必须得到完全一致的字节序列与 hash。
 *  2. **可比较** —— key 排序让 diff 工具直接 diff 规范化后的字符串。
 *  3. **剥离噪音** —— undefined / null / 空字符串 / 空数组 / 空对象视为「无信息」并剔除，
 *     避免 `body = { a: 1 }` 与 `body = { a: 1, b: null }` 产生不同 hash。
 *  4. **保持类型** —— 数值、布尔、字符串保留字面区分（1 vs "1" 是不同字段）。
 *  5. **无副作用** —— 不修改入参对象。
 */
import { createHash } from 'node:crypto';

/** 视为「无信息」需剔除的值 */
function isEmptyValue(v: unknown): boolean {
  if (v === undefined) return true;
  if (v === null) return true;
  if (typeof v === 'string' && v.length === 0) return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0) {
    return true;
  }
  return false;
}

/** 递归规范化 */
export function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const arr = value
      .map((item) => canonicalize(item))
      .filter((item) => !isEmptyValue(item));
    return arr;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(); // 字典序
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      const v = canonicalize(obj[k]);
      if (!isEmptyValue(v)) {
        out[k] = v;
      }
    }
    return out;
  }
  // primitive: number / boolean / string — 原样保留
  return value;
}

/** 序列化为稳定 JSON 字符串（key 已排序，无空字段） */
export function canonicalizeToString(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** SHA-256 hex 内容地址（64 字符小写） */
export function contentAddress(value: unknown): string {
  return createHash('sha256').update(canonicalizeToString(value), 'utf8').digest('hex');
}

/** SHA-256 hex，作用于任意字符串（用于 audit prev_hash 链 / payload 锚定） */
export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}
