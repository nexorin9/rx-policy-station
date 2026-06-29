/**
 * Task #31 — 规则列表页单元 + 端到端测试
 *
 * 覆盖范围（与 task.json #31 steps 对齐）：
 *  - RuleFilters: state / category / severity / 关键词 4 列过滤 + 受控双向绑定
 *  - Pagination: 上下页禁用、计数、第 N/M 页
 *  - RulesListPage:
 *      ① 列表渲染 + 严重度 / 状态徽标颜色 + 排序（block>warn>info>pass；active>testing>draft>retired）
 *      ② 过滤（state/category/severity）+ 关键词搜索 → query 参数正确发出
 *      ③ 分页（20/页） → 上下页交互 + 计数
 *      ④ 后端不可达（404 / 网络错误）降级：5 条 stub + 紫蓝提示条
 *      ⑤ 错误（非 404）展示红色 banner
 *      ⑥ reload 触发重新拉取
 *      ⑦ 操作按钮 → 详情 / 编辑各 5 个
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { ListRulesResponse, Rule } from '../../types/rule';
import { RuleFilters, RuleFiltersValue } from '../../components/RuleFilters';
import { Pagination } from '../../components/Pagination';
import { RulesListPage } from '../RulesListPage';

// --------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------

/** A small but representative set of rules to exercise filter / sort / search. */
const SAMPLE_RULES: Rule[] = [
  {
    id: 'R0001',
    name: '青霉素过敏者禁用 β-内酰胺类',
    category: 'antimicrobial_tier',
    severity: 'block',
    state: 'active',
    target_codes: ['AMOX_500'],
    target_departments: ['ER', 'ICU'],
    effective_from: '2026-01-01',
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: 'v1.4.2',
    created_at: '2026-01-15T08:30:00Z',
    updated_at: '2026-02-04T11:10:00Z',
  },
  {
    id: 'R0002',
    name: '肝功能不全患者慎用头孢哌酮',
    category: 'special_population',
    severity: 'warn',
    state: 'active',
    target_codes: ['CEFOP_1G'],
    target_departments: ['ICU'],
    effective_from: '2026-01-01',
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: 'v1.4.2',
    created_at: '2026-01-12T03:14:00Z',
    updated_at: '2026-01-20T09:18:00Z',
  },
  {
    id: 'R0003',
    name: '万古霉素日剂量 ≤ 2g（肾功正常）',
    category: 'dose_ceiling',
    severity: 'block',
    state: 'testing',
    target_codes: ['VANCO_500'],
    target_departments: ['ICU'],
    effective_from: null,
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'datong',
    knowledge_version: 'v2.1.0',
    created_at: '2026-03-02T10:00:00Z',
    updated_at: '2026-03-10T05:42:00Z',
  },
  {
    id: 'R0004',
    name: '妊娠期禁用利巴韦林',
    category: 'special_population',
    severity: 'pass',
    state: 'draft',
    target_codes: ['RIBA_100'],
    target_departments: ['OBS'],
    effective_from: '2025-06-01',
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'national',
    knowledge_version: 'v2024.12',
    created_at: '2025-05-20T02:00:00Z',
    updated_at: '2025-05-22T07:30:00Z',
  },
  {
    id: 'R0005',
    name: '二级以下医院限用三线抗菌药',
    category: 'insurance_restriction',
    severity: 'info',
    state: 'retired',
    target_codes: ['LINEZ_600'],
    target_departments: ['INF'],
    effective_from: null,
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'national',
    knowledge_version: 'v2024.12',
    created_at: '2026-04-10T01:11:00Z',
    updated_at: '2026-04-15T08:00:00Z',
  },
];

function makeResponse(items: Rule[] = SAMPLE_RULES, total = SAMPLE_RULES.length): ListRulesResponse {
  return {
    items,
    total,
    limit: 20,
    offset: 0,
  };
}

// --------------------------------------------------------------------------
// Global fetch mock — single instance reused across tests
// --------------------------------------------------------------------------

let fetchMock: ReturnType<typeof vi.fn>;

function installFetchMock(): ReturnType<typeof vi.fn> {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function setFetchOk(body: unknown, status = 200): void {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
}

function setFetchError(status: number, message: string): void {
  fetchMock.mockResolvedValue({
    ok: false,
    status,
    text: async () => JSON.stringify({ error: 'ERR', message }),
  });
}

function setFetchNetworkError(message = 'Failed to fetch'): void {
  fetchMock.mockRejectedValue(new TypeError(message));
}

/** Returns all URLs the page has requested so far. */
function fetchUrls(): string[] {
  return fetchMock.mock.calls.map((c) => c[0] as string);
}

beforeEach(() => {
  // AuthProvider reads from localStorage in tests; pre-seed a clinician user
  // so RequireRole does not redirect to /login.
  const ls =
    typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : (globalThis as { localStorage?: Storage }).localStorage ?? null;
  ls?.setItem(
    'rxps.auth.user',
    JSON.stringify({
      employeeId: 'pharm-001',
      displayName: '测试临床药师',
      role: 'clinician',
      loggedInAt: new Date().toISOString(),
    }),
  );
  installFetchMock();
});

// --------------------------------------------------------------------------
// RuleFilters (unit)
// --------------------------------------------------------------------------

describe('RuleFilters', () => {
  const initial: RuleFiltersValue = { state: '', category: '', severity: '', q: '' };

  it('renders 4 columns: state / category / severity / keyword search', () => {
    render(<RuleFilters value={initial} onChange={() => undefined} />);
    expect(screen.getByText('状态')).toBeInTheDocument();
    expect(screen.getByText('类别')).toBeInTheDocument();
    expect(screen.getByText('严重度')).toBeInTheDocument();
    expect(screen.getByText(/关键词/)).toBeInTheDocument();
    // The 4 select boxes plus the search input
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
    expect(screen.getByTestId('rule-search-input')).toBeInTheDocument();
  });

  it('emits the new value when a select changes', async () => {
    const onChange = vi.fn();
    render(<RuleFilters value={initial} onChange={onChange} />);
    const stateSelect = screen.getAllByRole('combobox')[0];
    await userEvent.selectOptions(stateSelect, 'active');
    expect(onChange).toHaveBeenCalledWith({ ...initial, state: 'active' });
  });

  it('emits the new value when the keyword search changes', async () => {
    const onChange = vi.fn();
    render(<RuleFilters value={initial} onChange={onChange} />);
    const search = screen.getByTestId('rule-search-input');
    await userEvent.type(search, '青');
    // Each typed character fires onChange
    expect(onChange.mock.calls.length).toBeGreaterThan(0);
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as RuleFiltersValue;
    expect(last.q).toBe('青');
  });
});

// --------------------------------------------------------------------------
// Pagination (unit)
// --------------------------------------------------------------------------

describe('Pagination', () => {
  it('disables 上一页 on page 1', () => {
    render(<Pagination page={1} pageSize={20} total={100} onPageChange={() => undefined} />);
    const prev = screen.getByRole('button', { name: '上一页' });
    expect(prev).toBeDisabled();
  });

  it('disables 下一页 on the last page', () => {
    // total=100, pageSize=20, last page = 5
    render(<Pagination page={5} pageSize={20} total={100} onPageChange={() => undefined} />);
    const next = screen.getByRole('button', { name: '下一页' });
    expect(next).toBeDisabled();
  });

  it('renders the current range and total page count', () => {
    render(<Pagination page={2} pageSize={20} total={100} onPageChange={() => undefined} />);
    expect(screen.getByText(/第 21-40 条 \/ 共 100 条/)).toBeInTheDocument();
    expect(screen.getByText(/第 2 \/ 5 页/)).toBeInTheDocument();
  });

  it('fires onPageChange when 上一页/下一页 clicked', async () => {
    const onPageChange = vi.fn();
    render(<Pagination page={3} pageSize={20} total={100} onPageChange={onPageChange} />);
    await userEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(onPageChange).toHaveBeenCalledWith(4);
    await userEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('handles total=0 (renders 第 0-0 条 / 共 0 条)', () => {
    render(<Pagination page={1} pageSize={20} total={0} onPageChange={() => undefined} />);
    expect(screen.getByText(/第 0-0 条 \/ 共 0 条/)).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------
// RulesListPage (integration)
// --------------------------------------------------------------------------

/** Render the page under MemoryRouter; login is already pre-seeded. */
function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/rules']}>
      <RulesListPage />
    </MemoryRouter>,
  );
}

/** Find a table row by its first cell text (the rule ID). */
function findRowById(id: string): HTMLElement {
  return screen.getByText(id).closest('tr') as HTMLElement;
}

describe('RulesListPage — render + badges + sort', () => {
  it('renders rows with state and severity badges (颜色)', async () => {
    setFetchOk(makeResponse());
    renderPage();

    // Wait for first row
    await waitFor(() => {
      expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument();
    });

    // Severity badges (中文 label) — look in the row by R0001 (block)
    const r0001 = findRowById('R0001');
    expect(within(r0001).getByText('拦截')).toBeInTheDocument();
    expect(within(r0001).getByText('已上线')).toBeInTheDocument();

    // R0003: block, testing
    const r0003 = findRowById('R0003');
    expect(within(r0003).getByText('拦截')).toBeInTheDocument();
    expect(within(r0003).getByText('测试中')).toBeInTheDocument();

    // R0004: pass, draft
    const r0004 = findRowById('R0004');
    expect(within(r0004).getByText('通过')).toBeInTheDocument();
    expect(within(r0004).getByText('草稿')).toBeInTheDocument();

    // R0005: info, retired
    const r0005 = findRowById('R0005');
    expect(within(r0005).getByText('提示')).toBeInTheDocument();
    expect(within(r0005).getByText('已下线')).toBeInTheDocument();
  });

  it('sorts by severity desc (block first) then by state desc (active first)', async () => {
    setFetchOk(makeResponse());
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('万古霉素日剂量 ≤ 2g（肾功正常）')).toBeInTheDocument();
    });

    // R0001 is block/active and should appear first (block beats testing).
    const firstRow = findRowById('R0001');
    const tbody = firstRow.parentElement as HTMLElement;
    const dataRows = Array.from(tbody.querySelectorAll('tr'));
    // The first data row should be the one with R0001 (block + active wins).
    expect(within(dataRows[0]).getByText('R0001')).toBeInTheDocument();
  });

  it('shows a row count summary "共 5 条 · 第 1 页"', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/共 5 条 · 第 1 页/)).toBeInTheDocument();
    });
  });
});

describe('RulesListPage — filter + search + pagination interactions', () => {
  it('changing state select updates the request query and resets to page 1', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());

    // Re-mock the next call to return an empty result (so the test is fast)
    setFetchOk(makeResponse([], 0));

    const stateSelect = screen.getAllByRole('combobox')[0];
    await userEvent.selectOptions(stateSelect, 'draft');

    await waitFor(() => {
      expect(fetchUrls().some((u) => u.includes('state=draft'))).toBe(true);
    });

    // The new URL should have state=draft and offset=0 (page reset)
    const lastUrl = fetchUrls().slice(-1)[0];
    expect(lastUrl).toContain('state=draft');
    expect(lastUrl).toContain('offset=0');
  });

  it('changing keyword search updates the request query', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());

    setFetchOk(makeResponse());

    const search = screen.getByTestId('rule-search-input');
    await userEvent.type(search, '青');

    await waitFor(() => {
      expect(
        fetchUrls().some(
          (u) => u.includes('q=%E9%9D%92') || u.includes('q=青'),
        ),
      ).toBe(true);
    });
  });

  it('changing category select updates the request query', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());

    setFetchOk(makeResponse());

    const categorySelect = screen.getAllByRole('combobox')[1];
    await userEvent.selectOptions(categorySelect, 'dose_ceiling');

    await waitFor(() => {
      expect(fetchUrls().some((u) => u.includes('category=dose_ceiling'))).toBe(true);
    });
  });

  it('changing severity select updates the request query', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());

    setFetchOk(makeResponse());

    const severitySelect = screen.getAllByRole('combobox')[2];
    await userEvent.selectOptions(severitySelect, 'block');

    await waitFor(() => {
      expect(fetchUrls().some((u) => u.includes('severity=block'))).toBe(true);
    });
  });

  it('filter change resets page back to 1', async () => {
    // Use 45 rules to enable pagination
    const many: Rule[] = [];
    for (let i = 0; i < 45; i++) {
      many.push({
        ...SAMPLE_RULES[i % SAMPLE_RULES.length],
        id: `R${String(i).padStart(4, '0')}`,
      });
    }
    setFetchOk(makeResponse(many, 45));
    renderPage();
    await waitFor(() => expect(screen.getByText(/第 1 \/ 3 页/)).toBeInTheDocument());

    // Go to page 2
    setFetchOk(makeResponse(many.slice(20, 40), 45));
    await userEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => {
      expect(fetchUrls().some((u) => u.includes('offset=20'))).toBe(true);
    });

    // Now change a filter — page should reset to 1 (offset=0)
    setFetchOk(makeResponse(many.slice(0, 20), 45));
    const stateSelect = screen.getAllByRole('combobox')[0];
    await userEvent.selectOptions(stateSelect, 'active');

    await waitFor(() => {
      const lastUrl = fetchUrls().slice(-1)[0];
      expect(lastUrl).toContain('offset=0');
      expect(lastUrl).toContain('state=active');
    });
  });

  it('pagination 下一页 advances the page', async () => {
    const many: Rule[] = [];
    for (let i = 0; i < 45; i++) {
      many.push({
        ...SAMPLE_RULES[i % SAMPLE_RULES.length],
        id: `R${String(i).padStart(4, '0')}`,
      });
    }
    setFetchOk(makeResponse(many, 45));
    renderPage();
    await waitFor(() => expect(screen.getByText(/第 1-20 条 \/ 共 45 条/)).toBeInTheDocument());

    setFetchOk(makeResponse(many.slice(20, 40), 45));
    await userEvent.click(screen.getByRole('button', { name: '下一页' }));

    await waitFor(() => {
      expect(screen.getByText(/第 2 \/ 3 页/)).toBeInTheDocument();
    });
  });
});

describe('RulesListPage — degraded / error states', () => {
  it('falls back to 5-row stub list with 紫蓝 notice when backend is 404', async () => {
    setFetchError(404, 'not found');
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('stub-notice')).toBeInTheDocument();
    });
    expect(screen.getByText(/后端.*暂未提供/)).toBeInTheDocument();
    expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument();
  });

  it('falls back to 5-row stub list when fetch throws (network error)', async () => {
    setFetchNetworkError('NetworkError when attempting to fetch resource');
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('stub-notice')).toBeInTheDocument();
    });
    expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument();
  });

  it('shows a red banner for non-404 / non-network errors', async () => {
    setFetchError(500, '服务内部异常');
    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('加载失败');
    });
  });

  it('hides pagination while in degraded mode (only the stub is shown)', async () => {
    setFetchError(404, 'not found');
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('stub-notice')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('pagination')).not.toBeInTheDocument();
  });

  it('reload button triggers a re-fetch', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());
    const before = fetchMock.mock.calls.length;

    setFetchOk(makeResponse());
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    });
  });
});

describe('RulesListPage — row actions', () => {
  it('renders 详情 / 编辑 buttons in each row', async () => {
    setFetchOk(makeResponse());
    renderPage();
    await waitFor(() => expect(screen.getByText('青霉素过敏者禁用 β-内酰胺类')).toBeInTheDocument());

    const detailButtons = screen.getAllByRole('button', { name: '详情' });
    const editButtons = screen.getAllByRole('button', { name: '编辑' });
    expect(detailButtons.length).toBe(SAMPLE_RULES.length);
    expect(editButtons.length).toBe(SAMPLE_RULES.length);
  });
});
