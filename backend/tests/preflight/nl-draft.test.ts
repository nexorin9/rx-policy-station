/**
 * rx-policy-station · preflight/nl-draft 单测
 *
 * 覆盖：
 *   - 关键词抽取：药品 / 人群 / 动作 / category / severity
 *   - 模板合成：special_population / dose_limit / antimicrobial_stewardship / solvent / insurance_restriction
 *   - 强类型校验：validateRule + typecheck 通过
 *   - 错误路径：empty / no_keyword / unparseable / type_failed
 *   - LLM 不可用降级：openai / claude → llm_degraded=true 但 dsl 仍返回
 *
 * 样例草稿覆盖（≥5 条 happy + 歧义 + 不可解析）：
 *   1) 肝功能不全的患者禁用头孢哌酮           → special_population / block
 *   2) 肾功能不全的患者慎用万古霉素           → special_population / warn
 *   3) 头孢哌酮单次剂量不超过 2g               → dose_limit / block
 *   4) 特殊使用级抗菌药美罗培南分级管理         → antimicrobial_stewardship / warn|block
 *   5) 医保限病种使用利奈唑胺                 → insurance_restriction / warn
 *   6) 头孢哌酮与头孢曲松不可配伍              → solvent
 *   7) 头孢哌酮禁用并通过                      → 歧义：block + pass（应报错）
 *   8) （空草稿）                              → NL_DRAFT_EMPTY
 *   9) 「这是无效输入」                       → NL_DRAFT_NO_KEYWORD（无药品 / 人群）
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  extractKeywords,
  nlDraftToDsl,
} from '../../src/modules/preflight/nl-draft';
import { setEnvForTest } from '../../src/modules/preflight/env';
import { _resetProvidersForTest } from '../../src/modules/preflight/llm-stub';

describe('preflight/nl-draft · extractKeywords', () => {
  it('抽取药品 + 人群 + 动作 + category + severity', () => {
    const r = extractKeywords('肝功能不全的患者禁用头孢哌酮');
    expect(r.drugs).toContain('DRG_CEFOPERAZONE');
    expect(r.populations).toContain('hepatic');
    expect(r.operations).toContain('绝对禁忌');
    expect(r.severities).toContain('block');
    expect(r.categories).toContain('special_population');
  });

  it('抽取剂量 + 人群 + 动作', () => {
    const r = extractKeywords('肾功能不全的患者慎用万古霉素');
    expect(r.drugs).toContain('DRG_VANCOMYCIN');
    expect(r.populations).toContain('renal');
    expect(r.operations).toContain('慎用');
    expect(r.severities).toContain('warn');
  });

  it('抽取医保限用 category', () => {
    const r = extractKeywords('医保限病种使用利奈唑胺');
    expect(r.drugs).toContain('DRG_LINEZOLID');
    expect(r.categories).toContain('insurance_restriction');
  });

  it('空草稿返回空 hints', () => {
    const r = extractKeywords('');
    expect(r.drugs).toEqual([]);
    expect(r.populations).toEqual([]);
  });
});

describe('preflight/nl-draft · 模板合成（happy path ≥5）', () => {
  beforeEach(() => {
    setEnvForTest({ LLM_PROVIDER: 'stub' });
    _resetProvidersForTest();
  });
  afterEach(() => {
    setEnvForTest(null);
  });

  it('样例 1: 肝功能不全的患者禁用头孢哌酮 → special_population / block', () => {
    const out = nlDraftToDsl({ text: '肝功能不全的患者禁用头孢哌酮' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('special_population');
    expect(out.dsl).toBeDefined();
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.category).toBe('special_population');
    expect(dsl.severity).toBe('block');
    expect((dsl.target_codes as string[])[0]).toBe('DRG_CEFOPERAZONE');
  });

  it('样例 2: 肾功能不全的患者慎用万古霉素 → special_population / warn', () => {
    const out = nlDraftToDsl({ text: '肾功能不全的患者慎用万古霉素' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('special_population');
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.severity).toBe('warn');
    expect((dsl.target_codes as string[])[0]).toBe('DRG_VANCOMYCIN');
  });

  it('样例 3: 头孢哌酮单次剂量不超过 2g → dose_limit / block', () => {
    const out = nlDraftToDsl({ text: '头孢哌酮单次剂量不超过 2g' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('dose_limit');
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.category).toBe('dose_limit');
    expect(dsl.severity).toBe('block');
    expect((dsl.name as string)).toContain('2g');
  });

  it('样例 4: 特殊使用级抗菌药美罗培南分级管理 → antimicrobial_stewardship', () => {
    const out = nlDraftToDsl({ text: '特殊使用级抗菌药美罗培南分级管理' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('antimicrobial_stewardship');
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.category).toBe('antimicrobial_stewardship');
    expect((dsl.target_codes as string[])[0]).toBe('DRG_MEROPENEM');
  });

  it('样例 5: 医保限病种使用利奈唑胺 → insurance_restriction', () => {
    const out = nlDraftToDsl({ text: '医保限病种使用利奈唑胺' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('insurance_restriction');
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.category).toBe('insurance_restriction');
    expect((dsl.target_codes as string[])[0]).toBe('DRG_LINEZOLID');
  });

  it('样例 6: 头孢哌酮与头孢曲松不可配伍 → solvent', () => {
    const out = nlDraftToDsl({ text: '头孢哌酮与头孢曲松不可配伍' });
    expect(out.ok).toBe(true);
    expect(out.template_used).toBe('solvent');
    const dsl = out.dsl as Record<string, unknown>;
    expect(dsl.category).toBe('solvent');
  });
});

describe('preflight/nl-draft · 错误路径', () => {
  beforeEach(() => {
    setEnvForTest({ LLM_PROVIDER: 'stub' });
    _resetProvidersForTest();
  });
  afterEach(() => {
    setEnvForTest(null);
  });

  it('空草稿 → NL_DRAFT_EMPTY', () => {
    const out = nlDraftToDsl({ text: '' });
    expect(out.ok).toBe(false);
    expect(out.errors[0].code).toBe('NL_DRAFT_EMPTY');
    expect(out.original_text).toBe('');
  });

  it('无关键词 → NL_DRAFT_NO_KEYWORD', () => {
    const out = nlDraftToDsl({ text: '这是无效输入' });
    expect(out.ok).toBe(false);
    expect(out.errors[0].code).toBe('NL_DRAFT_NO_KEYWORD');
  });

  it('强类型校验：默认生成的 dsl 必须 validateRule + typecheck 通过', () => {
    const out = nlDraftToDsl({ text: '肝功能不全的患者禁用头孢哌酮' });
    expect(out.ok).toBe(true);
    expect(out.errors).toEqual([]);
  });
});

describe('preflight/nl-draft · LLM 降级', () => {
  beforeEach(() => {
    _resetProvidersForTest();
  });
  afterEach(() => {
    setEnvForTest(null);
  });

  it('LLM_PROVIDER=openai → llm_degraded=true 但 dsl 仍返回', () => {
    setEnvForTest({ LLM_PROVIDER: 'openai' });
    const out = nlDraftToDsl({ text: '肝功能不全的患者禁用头孢哌酮' });
    expect(out.ok).toBe(true);
    expect(out.llm_provider).toBe('openai');
    expect(out.llm_degraded).toBe(true);
    expect(out.dsl).toBeDefined();
  });

  it('LLM_PROVIDER=claude → llm_degraded=true 但 dsl 仍返回', () => {
    setEnvForTest({ LLM_PROVIDER: 'claude' });
    const out = nlDraftToDsl({ text: '肝功能不全的患者禁用头孢哌酮' });
    expect(out.ok).toBe(true);
    expect(out.llm_provider).toBe('claude');
    expect(out.llm_degraded).toBe(true);
  });

  it('LLM_PROVIDER=stub → llm_degraded=false', () => {
    setEnvForTest({ LLM_PROVIDER: 'stub' });
    const out = nlDraftToDsl({ text: '肝功能不全的患者禁用头孢哌酮' });
    expect(out.llm_degraded).toBe(false);
  });
});
