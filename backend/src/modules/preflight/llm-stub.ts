/**
 * rx-policy-station · preflight/llm-stub
 *
 * 「可拔插 LLM」接口 —— 让 NL → DSL 翻译在真实 LLM 不可用时仍可降级到 stub。
 *
 * 设计要点：
 *   - 默认 LLM_PROVIDER=stub（确定性规则匹配 + 模板生成）
 *   - openai / claude 仅留接口，MVP 实际不可用；环境变量切换但行为等价 stub
 *   - 不可用 → 抛 LlmUnavailableError，调用方降级到 deterministic 路径
 *   - 注册表 + registerLlmProvider() 让真实 LLM 接入只需在 startup 调一次
 *
 * 与 workflow/preflight.ts 的 LLM provider 共享「同形不同值」的命名空间：
 *   - workflow.preflight 是「规则预审」（已有/候选对比）
 *   - preflight.nl-draft 是「NL → DSL 翻译」（从草稿到结构化）
 * 二者 LLM 不可用时都按 stub 降级；env 同名变量互不冲突
 */

import { ENV_LLM_PROVIDER_FOR_TEST, type LlmProviderName } from './env';

// Re-export for consumers
export type { LlmProviderName } from './env';

// =============================================================================
// 类型
// =============================================================================

export interface LlmDraftRequest {
  /** 自然语言草稿（中文） */
  text: string;
  /** 已抽取的关键词（由 deterministic 阶段产出，避免 LLM 重复解析） */
  extracted: ExtractedDraftHints;
  /** deterministic 阶段已经生成的候选 DSL（供 LLM 校对 / 修正） */
  candidate_dsl?: Record<string, unknown>;
  /** env override */
  llm_provider?: LlmProviderName;
}

export interface LlmDraftResponse {
  dsl?: Record<string, unknown>;
  /** LLM 校对后的修订建议（仅 message 字段等局部修正） */
  revisions?: Array<{ field: string; before: unknown; after: unknown; reason: string }>;
  /** LLM 不可用 / 拒绝时返回的错误码 */
  error_code?: 'LLM_UNAVAILABLE' | 'LLM_TIMEOUT' | 'LLM_PARSE_FAILED';
  /** provider 名称（用于回显） */
  provider: LlmProviderName;
}

export interface ExtractedDraftHints {
  drugs: string[];           // 提到的药品
  populations: string[];     // 提到的人群（孕妇/儿童/老人/肝/肾/过敏）
  operations: string[];      // 动作（禁用/慎用/限制/不超过/分级）
  categories: string[];      // 推断的 category
  severities: string[];      // 推断的 severity
  raw_keywords: string[];    // 全部命中的关键词（debug）
}

// =============================================================================
// 错误
// =============================================================================

export class LlmUnavailableError extends Error {
  readonly code: 'LLM_UNAVAILABLE' | 'LLM_TIMEOUT' | 'LLM_PARSE_FAILED';
  readonly provider: LlmProviderName;
  constructor(code: LlmUnavailableError['code'], provider: LlmProviderName, message: string) {
    super(message);
    this.code = code;
    this.provider = provider;
    this.name = 'LlmUnavailableError';
  }
}

// =============================================================================
// LLM Provider 接口
// =============================================================================

export interface LlmProvider {
  readonly name: LlmProviderName;
  readonly available: boolean;
  /** 把候选 DSL 喂给 LLM 校对；不可用时直接抛 LlmUnavailableError */
  refine(request: LlmDraftRequest): Promise<LlmDraftResponse>;
}

// =============================================================================
// Stub 实现（默认，MVP 全部走这条）
// =============================================================================

class StubLlmProvider implements LlmProvider {
  readonly name: LlmProviderName = 'stub';
  readonly available = true;

  async refine(request: LlmDraftRequest): Promise<LlmDraftResponse> {
    // stub 路径：不修改候选 DSL；返回 provider 标记，便于调用方记录
    return {
      dsl: request.candidate_dsl,
      provider: 'stub',
    };
  }
}

// =============================================================================
// 占位 Provider（openai / claude）：MVP 不可用，调用直接抛错
// =============================================================================

class PlaceholderLlmProvider implements LlmProvider {
  readonly name: LlmProviderName;
  readonly available = false;
  constructor(name: LlmProviderName) {
    this.name = name;
  }
  async refine(_request: LlmDraftRequest): Promise<LlmDraftResponse> {
    throw new LlmUnavailableError(
      'LLM_UNAVAILABLE',
      this.name,
      `provider '${this.name}' is a placeholder in MVP; set LLM_PROVIDER=stub or register a real provider via registerLlmProvider()`,
    );
  }
}

// =============================================================================
// Provider 注册表
// =============================================================================

const _providers: Record<string, LlmProvider> = {
  stub: new StubLlmProvider(),
  openai: new PlaceholderLlmProvider('openai'),
  claude: new PlaceholderLlmProvider('claude'),
};

export function registerLlmProvider(name: LlmProviderName, provider: LlmProvider): void {
  _providers[name] = provider;
}

export function listLlmProviders(): Array<{ name: string; available: boolean }> {
  return Object.values(_providers).map((p) => ({ name: p.name, available: p.available }));
}

/** 解析请求要用的 provider（env override > 默认 stub） */
export function resolveLlmProvider(name?: LlmProviderName | string): LlmProvider {
  const envName = (name ?? ENV_LLM_PROVIDER_FOR_TEST()) as LlmProviderName;
  return _providers[envName] ?? _providers.stub!;
}

/** 单测可注入：override 默认 provider 选择 */
export function _resetProvidersForTest(): void {
  _providers.stub = new StubLlmProvider();
  _providers.openai = new PlaceholderLlmProvider('openai');
  _providers.claude = new PlaceholderLlmProvider('claude');
}
