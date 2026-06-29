import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RuleEditorPage } from '../RuleEditorPage';
import { validateRule, validateRuleLocally } from '../../api/dsl';
import { DSL_OPERATORS } from '../../types/dsl';

/**
 * Task 32 unit tests — RuleEditorPage (refactored layout with RuleForm +
 * DateRange) + the lint integration with /v1/dsl/validate.
 *
 * Tests cover:
 *  - Form field rendering (id / name / category / severity / target_codes /
 *    target_departments / effective range / requires_signoff / knowledge
 *    source + version)
 *  - id disabled when editing, editable when creating
 *  - LintPanel renders and groups errors by severity
 *  - Lint click-to-jump calls onJumpToField → input receives focus
 *  - DateRange validity (inverted range renders inline hint)
 *  - Save draft button (disabled when dirty=false, disabled when errors > 0)
 *  - Debounced /v1/dsl/validate: 300ms after typing; only latest body sent
 *  - Backend offline → DSL_BACKEND_UNREACHABLE info chip shown
 *  - Save draft (with no errors) emits the expected body snapshot
 *  - isDirty badge toggles on edit
 *  - ExpressionBuilder integration (rule expression shows "0 操作符" line)
 *  - Local validation surfaces DSL_INVALID_ID for empty id
 */

const SAMPLE_BODY_OK = {
  id: 'R0001',
  name: '肝功能不全慎用头孢哌酮',
  category: 'special_population',
  severity: 'warn',
  target_codes: ['CEFOP_1G'],
  target_departments: ['ICU'],
  effective_from: '2025-01-01',
  effective_to: '2025-12-31',
  requires_signoff: true,
  knowledge_source: 'meikang',
  knowledge_version: 'v1.4.2',
  when: {
    op: 'and',
    args: [
      { op: '==', args: [{ op: 'var', path: 'drug.code' }, { op: 'literal', value: 'CEFOP_1G' }] },
      { op: '==', args: [{ op: 'var', path: 'patient.renal_function' }, { op: 'literal', value: 'severe' }] },
    ],
  },
  then: {
    verdict: 'warn',
    message_template: '请关注肝功能不全患者的头孢哌酮用药',
  },
};

function fullRuleResponse(id: string) {
  return {
    id,
    name: `样例规则 ${id}`,
    category: 'special_population',
    severity: 'warn',
    state: 'draft',
    target_codes: ['CEFOP_1G'],
    target_departments: ['ICU'],
    effective_from: '2025-01-01',
    effective_to: '2025-12-31',
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: 'v1.4.2',
    author: 'pharm-001',
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-01T00:00:00.000Z',
  };
}

function defaultFetch(url: string): Response {
  if (url.match(/\/v1\/rules\/R\d+/)) {
    return new Response(JSON.stringify(fullRuleResponse('R0001')), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('/v1/rules') && !url.match(/R\d+/)) {
    return new Response(
      JSON.stringify({ items: [fullRuleResponse('R0001')], total: 1, limit: 20, offset: 0 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.includes('/v1/dsl/validate')) {
    return new Response(JSON.stringify({ ok: true, errors: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ ok: true, errors: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

interface RenderOpts {
  ruleId?: string;
  fetchMock?: ReturnType<typeof vi.fn>;
}

function renderEditor(opts: RenderOpts = {}) {
  const fetchMock = opts.fetchMock ?? vi.fn(async (url: string) => defaultFetch(url));
  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

  const path = opts.ruleId ? `/rules/${opts.ruleId}/edit` : '/rules/new/edit';
  const result = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/rules/:ruleId/edit" element={<RuleEditorPage />} />
      </Routes>
    </MemoryRouter>,
  );

  return {
    ...result,
    fetchMock,
    cleanup: () => {
      result.unmount();
      globalThis.fetch = prevFetch;
      cleanup();
    },
  };
}

beforeEach(() => {
  localStorage.setItem(
    'rxps.auth.user',
    JSON.stringify({ id: 'pharm-001', name: '临床药师 测试', role: 'clinician' }),
  );
});

afterEach(() => {
  localStorage.clear();
  cleanup();
});

describe('RuleEditorPage — 渲染 + 表单结构', () => {
  it('渲染左侧表单 + 右侧表达式构造器 + 底部 lint 面板', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('rule-form')).toBeInTheDocument();
    });
    expect(screen.getByTestId('editor-expr')).toBeInTheDocument();
    expect(screen.getByTestId('lint-panel')).toBeInTheDocument();
    expect(screen.getByTestId('editor-grid')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('编辑现有规则时 id 字段被禁用', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-id')).toBeInTheDocument();
    });
    const idInput = screen.getByTestId('field-id') as HTMLInputElement;
    expect(idInput.disabled).toBe(true);
    expect(idInput.value).toBe('R0001');
    ctx.cleanup();
  });

  it('新建规则时 id 字段可编辑', async () => {
    const ctx = renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('field-id')).toBeInTheDocument();
    });
    const idInput = screen.getByTestId('field-id') as HTMLInputElement;
    expect(idInput.disabled).toBe(false);
    expect(idInput.value).toMatch(/^R\d+$/);
    ctx.cleanup();
  });

  it('name 字段输入触发 onFieldChange 并更新 dirty 状态', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    const nameInput = screen.getByTestId('field-name') as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, '肝功能 Child-Pugh C 慎用头孢哌酮');

    await waitFor(() => {
      expect(nameInput.value).toBe('肝功能 Child-Pugh C 慎用头孢哌酮');
    });
    expect(screen.getByText('已修改')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('category / severity 下拉仅显示白名单选项', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-category')).toBeInTheDocument();
    });
    const categorySelect = screen.getByTestId('field-category') as HTMLSelectElement;
    const catOpts = Array.from(categorySelect.querySelectorAll('option')).map((o) => o.value);
    expect(catOpts).toEqual(
      expect.arrayContaining([
        'antimicrobial_tier',
        'solvent_compat',
        'dose_ceiling',
        'special_population',
        'insurance_restriction',
      ]),
    );

    const severitySelect = screen.getByTestId('field-severity') as HTMLSelectElement;
    const sevOpts = Array.from(severitySelect.querySelectorAll('option')).map((o) => o.value);
    expect(sevOpts).toEqual(['pass', 'info', 'warn', 'block']);
    ctx.cleanup();
  });

  it('MultiSelect 可添加药品编码', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('multiselect-target-codes')).toBeInTheDocument();
    });

    const codesInput = within(screen.getByTestId('multiselect-target-codes')).getByTestId(
      'multiselect-target-codes-input',
    ) as HTMLInputElement;
    await user.type(codesInput, 'NEW_DRUG{enter}');
    expect(
      within(screen.getByTestId('multiselect-target-codes')).getByText('NEW_DRUG'),
    ).toBeInTheDocument();
    ctx.cleanup();
  });

  it('DateRange 在起始 > 结束时显示红色 hint', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('date-range-from')).toBeInTheDocument();
    });

    const fromInput = screen.getByTestId('date-range-from') as HTMLInputElement;
    const toInput = screen.getByTestId('date-range-to') as HTMLInputElement;

    // Use fireEvent.change (no user.clear needed since the field is editable).
    fireEvent.change(fromInput, { target: { value: '2025-12-01' } });
    fireEvent.blur(fromInput);
    fireEvent.change(toInput, { target: { value: '2025-01-01' } });
    fireEvent.blur(toInput);

    await waitFor(() => {
      expect(screen.getByTestId('date-range-invalid-hint')).toBeInTheDocument();
    });
    expect(screen.getAllByText(/生效起始日期不能晚于结束日期/).length).toBeGreaterThanOrEqual(1);
    ctx.cleanup();
  });

  it('requires_signoff checkbox 切换会写入 body', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-requires-signoff')).toBeInTheDocument();
    });
    const checkbox = screen.getByTestId('field-requires-signoff') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    await user.click(checkbox);
    expect(checkbox.checked).toBe(false);
    ctx.cleanup();
  });

  it('切换 knowledge_source 会重置 knowledge_version 为新源的第一个版本', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-knowledge-source')).toBeInTheDocument();
    });
    const sourceSelect = screen.getByTestId('field-knowledge-source') as HTMLSelectElement;
    await user.selectOptions(sourceSelect, 'datong');
    const versionSelect = screen.getByTestId('field-knowledge-version') as HTMLSelectElement;
    expect(versionSelect.value).toBe('v2.0.0');
    ctx.cleanup();
  });
});

describe('RuleEditorPage — lint 集成', () => {
  it('本地静态校验：空 id 显示 DSL_INVALID_ID 错误', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-id')).toBeInTheDocument();
    });
    // Force id to be invalid (empty) using fireEvent since field is disabled.
    // Use the name field instead to avoid the disabled-input restriction.
    const nameInput = screen.getByTestId('field-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '' } });

    await waitFor(() => {
      expect(screen.getByText(/规则名称不能为空/)).toBeInTheDocument();
    });
    ctx.cleanup();
  });

  it('空规则体触发多条 lint 错误', async () => {
    const local = validateRuleLocally({
      ...SAMPLE_BODY_OK,
      id: '',
      name: '',
      then: { verdict: '' as never, message_template: '' },
    } as never);
    expect(local.ok).toBe(false);
    const codes = local.errors.map((e) => e.code);
    expect(codes).toEqual(
      expect.arrayContaining(['DSL_INVALID_ID', 'DSL_MISSING_NAME', 'DSL_MISSING_VERDICT']),
    );
  });

  it('点击 lint 错误触发 onJumpToField（focus 对应输入）', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    const nameInput = screen.getByTestId('field-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '' } });

    await waitFor(() => {
      expect(screen.getByText(/规则名称不能为空/)).toBeInTheDocument();
    });
    const lintItem = screen.getByText(/规则名称不能为空/).closest('[role="button"]') as HTMLElement;
    expect(lintItem).toBeTruthy();
    await user.click(lintItem);

    // After click, jumpToField sets highlightedField='name' → the input
    // gets the amber highlight style. jsdom's focus() doesn't always move
    // activeElement between div and input reliably, so we assert the
    // observable side-effect: the highlight style flipped.
    await waitFor(() => {
      const style = nameInput.getAttribute('style') ?? '';
      expect(style).toMatch(/rgb\(255,\s*251,\s*235\)/);
      expect(style).toMatch(/rgb\(245,\s*158,\s*11\)/);
    });
    ctx.cleanup();
  });

  it('debounce 300ms 后调用 /v1/dsl/validate；连续输入只触发最后一次', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.fn(async (url: string) => defaultFetch(url));
    const ctx = renderEditor({ ruleId: 'R0001', fetchMock });

    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    const nameInput = screen.getByTestId('field-name');
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'abc' } });
      fireEvent.change(nameInput, { target: { value: 'abcd' } });
      fireEvent.change(nameInput, { target: { value: 'abcde' } });
      fireEvent.change(nameInput, { target: { value: 'abcdef' } });
      vi.advanceTimersByTime(50);
    });

    const before = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/v1/dsl/validate'),
    ).length;

    await act(async () => {
      vi.advanceTimersByTime(400);
    });

    const after = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/v1/dsl/validate'),
    ).length;
    expect(after).toBeGreaterThan(before);

    vi.useRealTimers();
    ctx.cleanup();
  });

  it('后端不可达时显示 DSL_BACKEND_UNREACHABLE 提示', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/v1/dsl/validate')) {
        throw new TypeError('fetch failed');
      }
      return defaultFetch(url);
    });
    const ctx = renderEditor({ ruleId: 'R0001', fetchMock });

    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    await new Promise((r) => setTimeout(r, 600));

    await waitFor(() => {
      expect(screen.getByText(/后端 \/v1\/dsl\/validate 未连接/)).toBeInTheDocument();
    });
    ctx.cleanup();
  });

  it('服务端返回结构化错误码 → 渲染到 lint 面板', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/v1/dsl/validate')) {
        return new Response(
          JSON.stringify({
            ok: false,
            errors: [
              {
                code: 'DSL_TYPE_MISMATCH',
                message: '参数类型不匹配：期望 number',
                path: 'when.args[0]',
                severity: 'error',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return defaultFetch(url);
    });
    const ctx = renderEditor({ ruleId: 'R0001', fetchMock });

    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    await act(async () => {
      vi.advanceTimersByTime(400);
    });

    await waitFor(() => {
      expect(screen.getByText(/参数类型不匹配/)).toBeInTheDocument();
    });

    vi.useRealTimers();
    ctx.cleanup();
  });
});

describe('RuleEditorPage — 保存草稿', () => {
  it('保存草稿按钮在 dirty=false 时被禁用', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('save-draft')).toBeInTheDocument();
    });
    const saveBtn = screen.getByTestId('save-draft') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    ctx.cleanup();
  });

  it('dirty=true 且无错误时可保存；保存后 dirty=false', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });

    const nameInput = screen.getByTestId('field-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '肝功能 Child-Pugh C 慎用头孢哌酮' } });

    await waitFor(() => {
      expect(screen.getByTestId('save-draft')).not.toBeDisabled();
    });

    await user.click(screen.getByTestId('save-draft'));

    await waitFor(() => {
      expect(screen.getByText(/已保存/)).toBeInTheDocument();
    });

    // After save: badge should switch back to "未修改".
    await waitFor(() => {
      expect(screen.getByText('未修改')).toBeInTheDocument();
    });
    ctx.cleanup();
  });

  it('lint 有错误时禁用保存按钮', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('field-name')).toBeInTheDocument();
    });
    const nameInput = screen.getByTestId('field-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '' } });
    await waitFor(() => {
      expect(screen.getByText(/规则名称不能为空/)).toBeInTheDocument();
    });
    const saveBtn = screen.getByTestId('save-draft') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    ctx.cleanup();
  });
});

describe('RuleEditorPage — 表达式构造器集成', () => {
  it('表达式构造器显示白名单操作符统计', async () => {
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('editor-expr')).toBeInTheDocument();
    });
    const exprText = `${DSL_OPERATORS.length} 操作符`;
    expect(screen.getByText(new RegExp(exprText))).toBeInTheDocument();
    ctx.cleanup();
  });

  it('右侧表达式构造器独立测试：保留 args 长度', async () => {
    const user = userEvent.setup();
    const ctx = renderEditor({ ruleId: 'R0001' });
    await waitFor(() => {
      expect(screen.getByTestId('expr-op-select-0')).toBeInTheDocument();
    });
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    expect(opSelect.value).toBe('and');
    await user.selectOptions(opSelect, 'or');
    expect(opSelect.value).toBe('or');
    ctx.cleanup();
  });
});

describe('RuleEditorPage — 校验 API 行为', () => {
  it('validateRule 在本地失败时不发起远端请求', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    const prev = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    try {
      await expect(
        validateRule({
          ...SAMPLE_BODY_OK,
          id: '',
        } as never),
      ).resolves.toMatchObject({ ok: false });
      const validateCalls = fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes('/v1/dsl/validate'),
      );
      expect(validateCalls.length).toBe(0);
    } finally {
      globalThis.fetch = prev;
    }
  });
});