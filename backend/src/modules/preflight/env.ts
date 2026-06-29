/**
 * rx-policy-station · preflight/env
 *
 * 集中读取 LLM_PROVIDER 等环境变量，避免在多处散落 process.env。
 *
 * 支持单测时通过 setEnvForTest() 注入；生产环境从 process.env 读取。
 */

export type LlmProviderName = 'stub' | 'openai' | 'claude';

const VALID_PROVIDERS: ReadonlyArray<LlmProviderName> = ['stub', 'openai', 'claude'];

export function ENV_LLM_PROVIDER(): LlmProviderName {
  const raw = process.env.LLM_PROVIDER;
  if (raw && (VALID_PROVIDERS as ReadonlyArray<string>).includes(raw)) {
    return raw as LlmProviderName;
  }
  return 'stub';
}

// 单测注入辅助
let _override: Partial<Record<string, string>> | null = null;

export function setEnvForTest(override: Partial<Record<string, string>> | null): void {
  _override = override;
}

export function ENV_LLM_PROVIDER_FOR_TEST(): LlmProviderName {
  if (_override && _override.LLM_PROVIDER) {
    const raw = _override.LLM_PROVIDER;
    if ((VALID_PROVIDERS as ReadonlyArray<string>).includes(raw)) {
      return raw as LlmProviderName;
    }
  }
  return ENV_LLM_PROVIDER();
}
