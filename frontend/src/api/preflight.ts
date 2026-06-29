/**
 * 预审 API 封装（task 23）
 *
 * 对应后端：backend/src/routes/workflow.ts > POST /v1/workflow/preflight
 *
 * 三种调用模式：
 *   - preflightByVersionHash(hash, opts) —— 后端从 DB 加载 candidate + 同 category active
 *   - preflightByCandidate(candidate, existing?, opts) —— 前端直接给 candidate + existing
 *   - preflightSafe(...) —— 不可达时返回 degraded 占位，不抛错
 */
import { apiRequest } from './client';
import type {
  PreflightHints as PreflightHintsData,
  PreflightConflict as PreflightConflictData,
  PreflightCoverageGap as PreflightCoverageGapData,
  PreflightSuggestion as PreflightSuggestionData,
} from '../components/PreflightHints';

export interface PreflightCandidateInput {
  version_hash?: string;
  category: string;
  severity: 'pass' | 'info' | 'warn' | 'block' | string;
  target_codes?: string[];
  target_departments?: string[];
  knowledge_source?: string | null;
  knowledge_version?: string | null;
  params?: Record<string, unknown> | null;
}

export interface PreflightExistingInput {
  version_hash: string;
  category: string;
  severity: string;
  target_codes: string[];
  target_departments?: string[];
  knowledge_source?: string | null;
  knowledge_version?: string | null;
  params?: Record<string, unknown> | null;
}

export interface PreflightRequestBody {
  version_hash?: string;
  candidate?: PreflightCandidateInput;
  existing?: PreflightExistingInput[];
  llm_provider?: string;
}

export interface PreflightResponse {
  hints: PreflightHintsData;
}

/**
 * 通过 version_hash 调后端预审（推荐）。
 * 后端从 DB 加载 candidate body + 同 category active + 跨 category 命中 candidate target_codes 的 active。
 */
export async function preflightByVersionHash(
  versionHash: string,
  opts: { llm_provider?: string } = {},
): Promise<PreflightHintsData> {
  const body: PreflightRequestBody = { version_hash: versionHash, ...opts };
  const res = await apiRequest<PreflightResponse>('/workflow/preflight', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.hints;
}

/**
 * 通过 candidate 调后端预审（编辑草稿时 candidate 未入库）。
 * existing 可选传同 category 现有 active 规则。
 */
export async function preflightByCandidate(
  candidate: PreflightCandidateInput,
  existing: PreflightExistingInput[] = [],
  opts: { llm_provider?: string } = {},
): Promise<PreflightHintsData> {
  const body: PreflightRequestBody = { candidate, existing, ...opts };
  const res = await apiRequest<PreflightResponse>('/workflow/preflight', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.hints;
}

/**
 * Safe 模式：后端不可达时返回 degraded 占位（不抛错），便于前端继续渲染。
 */
export async function preflightSafe(
  request: () => Promise<PreflightHintsData>,
): Promise<{ hints: PreflightHintsData | null; degraded: boolean; error?: string }> {
  try {
    const hints = await request();
    return { hints, degraded: false };
  } catch (e: any) {
    return {
      hints: null,
      degraded: true,
      error: e?.message ?? String(e),
    };
  }
}

// 重新导出组件类型，便于消费者统一引入
export type {
  PreflightHintsData,
  PreflightConflictData,
  PreflightCoverageGapData,
  PreflightSuggestionData,
};
