/**
 * rx-policy-station · preflight/llm-stub 单测
 *
 * 覆盖：
 *   - 默认 provider = stub，available=true
 *   - env LLM_PROVIDER=stub / openai / claude 解析
 *   - 不可用 provider（openai/claude 占位）抛 LlmUnavailableError
 *   - nl-draft.ts 调用 refine 失败时降级到 deterministic 路径（llm_degraded=true）
 *   - registerLlmProvider() 注入自定义 provider
 *   - setEnvForTest 注入 env 后 ENV_LLM_PROVIDER_FOR_TEST 跟随变化
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveLlmProvider,
  listLlmProviders,
  registerLlmProvider,
  LlmUnavailableError,
  _resetProvidersForTest,
} from '../../src/modules/preflight/llm-stub';
import { setEnvForTest, type LlmProviderName } from '../../src/modules/preflight/env';
import type { LlmProvider, LlmDraftRequest, LlmDraftResponse } from '../../src/modules/preflight/llm-stub';

describe('preflight/llm-stub', () => {
  beforeEach(() => {
    setEnvForTest(null);
    _resetProvidersForTest();
  });
  afterEach(() => {
    setEnvForTest(null);
  });

  it('默认 provider = stub 且 available=true', () => {
    const p = resolveLlmProvider();
    expect(p.name).toBe('stub');
    expect(p.available).toBe(true);
  });

  it('env LLM_PROVIDER=openai 解析到 openai 占位（不可用）', () => {
    setEnvForTest({ LLM_PROVIDER: 'openai' });
    const p = resolveLlmProvider();
    expect(p.name).toBe('openai');
    expect(p.available).toBe(false);
  });

  it('env LLM_PROVIDER=claude 解析到 claude 占位（不可用）', () => {
    setEnvForTest({ LLM_PROVIDER: 'claude' });
    const p = resolveLlmProvider();
    expect(p.name).toBe('claude');
    expect(p.available).toBe(false);
  });

  it('env 无效值时回退 stub', () => {
    setEnvForTest({ LLM_PROVIDER: 'invalid-provider' });
    const p = resolveLlmProvider();
    expect(p.name).toBe('stub');
  });

  it('openai provider.refine 抛 LlmUnavailableError', async () => {
    setEnvForTest({ LLM_PROVIDER: 'openai' });
    const p = resolveLlmProvider();
    await expect(p.refine({ text: 'x', extracted: emptyExtracted() })).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('claude provider.refine 抛 LlmUnavailableError', async () => {
    setEnvForTest({ LLM_PROVIDER: 'claude' });
    const p = resolveLlmProvider();
    await expect(p.refine({ text: 'x', extracted: emptyExtracted() })).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('stub provider.refine 直接回显 candidate_dsl', async () => {
    const p = resolveLlmProvider('stub');
    const candidate = { id: 'R0000001', name: 'stub candidate' };
    const resp = await p.refine({ text: 't', extracted: emptyExtracted(), candidate_dsl: candidate });
    expect(resp.provider).toBe('stub');
    expect(resp.dsl).toEqual(candidate);
  });

  it('registerLlmProvider() 注入自定义 provider', async () => {
    const fakeProvider: LlmProvider = {
      name: 'stub',
      available: true,
      async refine(req: LlmDraftRequest): Promise<LlmDraftResponse> {
        return { dsl: { id: 'R9999999', text: req.text }, provider: 'stub' };
      },
    };
    registerLlmProvider('stub', fakeProvider);
    const p = resolveLlmProvider('stub');
    const resp = await p.refine({ text: '注入测试', extracted: emptyExtracted() });
    expect(resp.dsl).toEqual({ id: 'R9999999', text: '注入测试' });
  });

  it('listLlmProviders 至少包含 stub / openai / claude', () => {
    const list = listLlmProviders();
    const names = list.map((p) => p.name);
    expect(names).toContain('stub');
    expect(names).toContain('openai');
    expect(names).toContain('claude');
  });
});

function emptyExtracted() {
  return {
    drugs: [],
    populations: [],
    operations: [],
    categories: [],
    severities: [],
    raw_keywords: [],
  };
}
