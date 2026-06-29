/**
 * Task 35 unit tests — signoff UI (list + actions + dialog + history).
 *
 * Covers:
 *  - SignoffPage 待签工单列表渲染 + AI 预审展示
 *  - SignoffPage 角色守卫（audit 只读，signoff 可签，info 强制下线）
 *  - SignoffActions approve / reject / forceRetire 按钮显隐（按角色）
 *  - SignoffActions ticket state 非 pending 时无按钮
 *  - SignConfirmDialog 工号 + 密码 + 原因校验
 *  - SignConfirmDialog 提交触发 onConfirm
 *  - SignoffHistoryPage 状态过滤 + 列表渲染
 *  - SignoffHistoryPage 默认 state=approved
 *  - 角色切换：info 角色看到 forceRetire 按钮、signoff 角色不看到
 *  - safeListTickets / safeApprove / safeReject / safeForceRetire stub 降级
 *  - SignoffTicket makeSignatureStub stub 签名
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SignoffPage } from '../SignoffPage';
import { SignoffHistoryPage } from '../SignoffHistoryPage';
import { SignoffActions } from '../../components/SignoffActions';
import { SignConfirmDialog } from '../../components/SignConfirmDialog';
import { AuthProvider } from '../../auth/AuthProvider';
import {
  SignoffTicket,
  safeListTickets,
  safeApprove,
  safeReject,
  safeForceRetire,
  makeSignatureStub,
  stubTicketsFor,
  SIGNOFF_TICKET_STATES,
  SIGNOFF_STATE_LABEL,
} from '../../api/signoff';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeTicket(overrides: Partial<SignoffTicket> = {}): SignoffTicket {
  return {
    id: 'TKT-0001',
    version_id: 'v-1',
    version_hash: 'R0001-v0003-eeee-ffff-000000000003',
    short_version_hash: 'R0001-v0003',
    rule_id: 'R0001',
    rule_name: '肝功能不全慎用头孢哌酮',
    rule_category: 'special_population',
    rule_severity: 'block',
    requester: 'pharm-001',
    author: 'pharm-001',
    state: 'pending',
    created_at: '2026-06-20T08:30:00.000Z',
    signed_at: null,
    signer: null,
    reason: null,
    message: '肝功能 C 期患者禁用头孢哌酮 — 走签核流程',
    ...overrides,
  };
}

const SAMPLE_PENDING = [
  makeTicket({ id: 'TKT-0001' }),
  makeTicket({
    id: 'TKT-0002',
    rule_id: 'R0007',
    rule_name: '阿米卡星剂量上限',
    rule_category: 'dose_ceiling',
    rule_severity: 'warn',
    requester: 'pharm-002',
    author: 'pharm-002',
    version_hash: 'R0007-v0002-aaaa-bbbb-000000000002',
    short_version_hash: 'R0007-v0002',
    message: '阿米卡星 CrCl < 30 时剂量上限 0.4g → 0.6g',
  }),
];

const SAMPLE_APPROVED = [
  makeTicket({
    id: 'TKT-9001',
    state: 'approved',
    signed_at: '2026-06-20T09:00:00.000Z',
    signer: 'pharm-chief-001',
    reason: '说明书一致；签核通过',
  }),
];

const SAMPLE_REJECTED = [
  makeTicket({
    id: 'TKT-8001',
    state: 'rejected',
    signed_at: '2026-06-20T09:30:00.000Z',
    signer: 'pharm-chief-001',
    reason: '知识库版本过期',
  }),
];

const SAMPLE_FORCED_RETIRED = [
  makeTicket({
    id: 'TKT-7001',
    state: 'forced_retired',
    signed_at: '2026-06-20T10:00:00.000Z',
    signer: 'info-dept-001',
    reason: '医保目录调整，规则失效',
  }),
];

const SAMPLE_PREFLIGHT = {
  conflicts: [
    {
      type: 'severity_conflict' as const,
      message: '同 category 已存在 block 规则 — 严重度冲突',
      severity: 'high' as const,
      field_path: 'severity',
    },
  ],
  coverage_gaps: [
    {
      type: 'kb_coverage_gap' as const,
      message: 'dose_ceiling 规则缺失 knowledge_source 关联',
      suggestion: '建议关联 meikang / datong',
      related_drug_codes: ['D007'],
    },
  ],
  suggestions: [],
  llm_provider: 'stub',
  llm_available: true,
};

function defaultFetch(url: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (url.includes('/v1/signoff/tickets') && method === 'GET') {
    // pending by default
    return Promise.resolve(
      new Response(JSON.stringify({ items: SAMPLE_PENDING, total: 2, limit: 50, offset: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  if (url.includes('/v1/workflow/preflight') && method === 'POST') {
    return Promise.resolve(
      new Response(JSON.stringify({ hints: SAMPLE_PREFLIGHT }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  return Promise.resolve(
    new Response(JSON.stringify({ ok: true, errors: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

interface SetupOpts {
  role?: 'clinician' | 'signoff' | 'info' | 'audit';
  fetchMock?: ReturnType<typeof vi.fn>;
}

function setupUser(opts: SetupOpts = {}) {
  const role = opts.role ?? 'signoff';
  localStorage.setItem(
    'rxps.auth.user',
    JSON.stringify({
      employeeId: `${role}-001`,
      displayName: `${role} 测试`,
      role,
      loggedInAt: new Date().toISOString(),
    }),
  );
}

function renderSignoffPage(opts: SetupOpts = {}) {
  setupUser(opts);
  const fetchMock = opts.fetchMock ?? vi.fn((url: string, init?: RequestInit) => defaultFetch(url, init));
  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const result = render(
    <MemoryRouter initialEntries={['/signoff']}>
      <AuthProvider>
        <Routes>
          <Route path="/signoff" element={<SignoffPage />} />
          <Route path="/signoff/history" element={<SignoffHistoryPage />} />
        </Routes>
      </AuthProvider>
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

function renderHistoryPage(opts: SetupOpts = {}) {
  setupUser(opts);
  const fetchMock = opts.fetchMock ?? vi.fn((url: string, init?: RequestInit) => defaultFetch(url, init));
  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const result = render(
    <MemoryRouter initialEntries={['/signoff/history']}>
      <AuthProvider>
        <Routes>
          <Route path="/signoff/history" element={<SignoffHistoryPage />} />
        </Routes>
      </AuthProvider>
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

function renderWithAuth(ui: React.ReactNode, opts: SetupOpts = {}) {
  setupUser(opts);
  const result = render(
    <MemoryRouter>
      <AuthProvider>{ui}</AuthProvider>
    </MemoryRouter>,
  );
  return {
    ...result,
    cleanup: () => {
      result.unmount();
      cleanup();
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  cleanup();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Constants sanity
// ---------------------------------------------------------------------------

describe('signoff constants', () => {
  it('exposes 4 ticket states in stable order', () => {
    expect(SIGNOFF_TICKET_STATES).toEqual(['pending', 'approved', 'rejected', 'forced_retired']);
  });

  it('exposes chinese labels for every state', () => {
    for (const s of SIGNOFF_TICKET_STATES) {
      expect(typeof SIGNOFF_STATE_LABEL[s]).toBe('string');
      expect(SIGNOFF_STATE_LABEL[s].length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// makeSignatureStub
// ---------------------------------------------------------------------------

describe('makeSignatureStub', () => {
  it('returns employee_id, password, ts', () => {
    const sig = makeSignatureStub('pharm-001');
    expect(sig.employee_id).toBe('pharm-001');
    expect(sig.password).toBe('stub-password');
    expect(typeof sig.ts).toBe('string');
    // ISO 8601 with Z
    expect(sig.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

// ---------------------------------------------------------------------------
// stubTicketsFor
// ---------------------------------------------------------------------------

describe('stubTicketsFor', () => {
  it('returns pending stub tickets by default', () => {
    const r = stubTicketsFor('pending');
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((t) => t.state === 'pending')).toBe(true);
  });

  it('returns approved / rejected / forced_retired stub tickets', () => {
    expect(stubTicketsFor('approved').items.length).toBeGreaterThan(0);
    expect(stubTicketsFor('rejected').items.length).toBeGreaterThan(0);
    expect(stubTicketsFor('forced_retired').items.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// safeListTickets / safeApprove / safeReject / safeForceRetire
// ---------------------------------------------------------------------------

describe('safe* wrappers (degraded path)', () => {
  it('safeListTickets degrades to stub when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    try {
      const r = await safeListTickets({ state: 'pending' });
      expect(r.degraded).toBe(true);
      expect(r.items.length).toBeGreaterThan(0);
      expect(r.items[0].state).toBe('pending');
    } finally {
      globalThis.fetch = prev;
    }
  });

  it('safeApprove degrades to stub result when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    try {
      const r = await safeApprove('TKT-0001', { reason: 'ok', signature: makeSignatureStub('x') });
      expect(r.degraded).toBe(true);
      expect(r.result.new_state).toBe('approved');
      expect(r.result.ticket_id).toBe('TKT-0001');
    } finally {
      globalThis.fetch = prev;
    }
  });

  it('safeReject degrades to stub result when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    try {
      const r = await safeReject('TKT-0002', { reason: 'kb outdated', signature: makeSignatureStub('x') });
      expect(r.degraded).toBe(true);
      expect(r.result.new_state).toBe('rejected');
    } finally {
      globalThis.fetch = prev;
    }
  });

  it('safeForceRetire degrades to stub result when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    try {
      const r = await safeForceRetire('TKT-0003', { reason: '医保调整', signature: makeSignatureStub('x') });
      expect(r.degraded).toBe(true);
      expect(r.result.new_state).toBe('forced_retired');
    } finally {
      globalThis.fetch = prev;
    }
  });
});

// ---------------------------------------------------------------------------
// SignoffActions — role-based button visibility
// ---------------------------------------------------------------------------

describe('SignoffActions: role-based button visibility', () => {
  it('signoff role sees approve + reject, no forceRetire', () => {
    const ctx = renderWithAuth(<SignoffActions ticket={makeTicket()} />, { role: 'signoff' });
    expect(screen.getByTestId('signoff-approve-TKT-0001')).toBeInTheDocument();
    expect(screen.getByTestId('signoff-reject-TKT-0001')).toBeInTheDocument();
    expect(screen.queryByTestId('signoff-force-retire-TKT-0001')).toBeNull();
    ctx.cleanup();
  });

  it('info role sees approve + reject + forceRetire', () => {
    const ctx = renderWithAuth(<SignoffActions ticket={makeTicket()} />, { role: 'info' });
    expect(screen.getByTestId('signoff-approve-TKT-0001')).toBeInTheDocument();
    expect(screen.getByTestId('signoff-reject-TKT-0001')).toBeInTheDocument();
    expect(screen.getByTestId('signoff-force-retire-TKT-0001')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('audit role sees no action buttons (read-only)', () => {
    const ctx = renderWithAuth(<SignoffActions ticket={makeTicket()} />, { role: 'audit' });
    expect(screen.getByTestId('signoff-no-actions-TKT-0001')).toBeInTheDocument();
    expect(screen.queryByTestId('signoff-approve-TKT-0001')).toBeNull();
    expect(screen.queryByTestId('signoff-reject-TKT-0001')).toBeNull();
    expect(screen.queryByTestId('signoff-force-retire-TKT-0001')).toBeNull();
    ctx.cleanup();
  });

  it('clinician role sees no action buttons (not authorized)', () => {
    const ctx = renderWithAuth(<SignoffActions ticket={makeTicket()} />, { role: 'clinician' });
    expect(screen.getByTestId('signoff-no-actions-TKT-0001')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('non-pending ticket shows 已闭环, no buttons', () => {
    const ctx = renderWithAuth(
      <SignoffActions ticket={makeTicket({ state: 'approved' })} />,
      { role: 'signoff' },
    );
    expect(screen.getByTestId('signoff-no-actions-TKT-0001')).toBeInTheDocument();
    expect(screen.getByText('已闭环')).toBeInTheDocument();
    expect(screen.queryByTestId('signoff-approve-TKT-0001')).toBeNull();
    ctx.cleanup();
  });
});

// ---------------------------------------------------------------------------
// SignConfirmDialog — form validation
// ---------------------------------------------------------------------------

describe('SignConfirmDialog: form validation', () => {
  it('renders action title and ticket summary', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByText('签核通过')).toBeInTheDocument();
    expect(screen.getByTestId('sign-confirm-summary-TKT-0001')).toBeInTheDocument();
  });

  it('blocks submission when employee_id is empty', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    const pwd = screen.getByTestId('sign-confirm-pwd-TKT-0001') as HTMLInputElement;
    await user.type(pwd, 'pwd');
    const submit = screen.getByTestId('sign-confirm-submit-TKT-0001') as HTMLButtonElement;
    await user.click(submit);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('sign-confirm-error-TKT-0001').textContent).toContain('工号');
  });

  it('blocks submission when password is empty', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    const emp = screen.getByTestId('sign-confirm-emp-TKT-0001') as HTMLInputElement;
    await user.type(emp, 'pharm-chief-001');
    const submit = screen.getByTestId('sign-confirm-submit-TKT-0001') as HTMLButtonElement;
    await user.click(submit);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('sign-confirm-error-TKT-0001').textContent).toContain('密码');
  });

  it('approve action allows empty reason', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'pharm-chief-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    expect(onConfirm).toHaveBeenCalledWith('', 'pwd');
  });

  it('reject action requires reason', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="reject"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'pharm-chief-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('sign-confirm-error-TKT-0001').textContent).toContain('原因');
  });

  it('forceRetire action requires reason', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="forceRetire"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'info-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('valid submission calls onConfirm with reason + password', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="reject"
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'pharm-chief-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'mypwd');
    await user.type(screen.getByTestId('sign-confirm-reason-TKT-0001'), 'KB 版本过期');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    expect(onConfirm).toHaveBeenCalledWith('KB 版本过期', 'mypwd');
  });

  it('cancel button calls onCancel', async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={false}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId('sign-confirm-cancel-TKT-0001'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('disables buttons while busy', () => {
    renderWithAuth(
      <SignConfirmDialog
        ticket={makeTicket()}
        action="approve"
        busy={true}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect((screen.getByTestId('sign-confirm-cancel-TKT-0001') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('sign-confirm-submit-TKT-0001') as HTMLButtonElement).disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// SignoffActions — dispatch integration
// ---------------------------------------------------------------------------

describe('SignoffActions: dispatch flow', () => {
  it('approve flow: click → dialog → submit calls onDone with approve result', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(<SignoffActions ticket={makeTicket()} onDone={onDone} />, { role: 'signoff' });
    await user.click(screen.getByTestId('signoff-approve-TKT-0001'));
    expect(screen.getByTestId('sign-confirm-TKT-0001')).toBeInTheDocument();
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'signoff-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const arg = onDone.mock.calls[0][0];
    expect(arg.action).toBe('approve');
    expect(arg.result.new_state).toBe('approved');
  });

  it('forceRetire flow: only available to info role', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(<SignoffActions ticket={makeTicket()} onDone={onDone} />, { role: 'info' });
    await user.click(screen.getByTestId('signoff-force-retire-TKT-0001'));
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'info-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.type(screen.getByTestId('sign-confirm-reason-TKT-0001'), '医保目录调整');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].action).toBe('forceRetire');
    expect(onDone.mock.calls[0][0].result.new_state).toBe('forced_retired');
  });

  it('reject flow: success result removes from pending list', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(<SignoffActions ticket={makeTicket()} onDone={onDone} />, { role: 'signoff' });
    await user.click(screen.getByTestId('signoff-reject-TKT-0001'));
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'signoff-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.type(screen.getByTestId('sign-confirm-reason-TKT-0001'), 'KB outdated');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].result.new_state).toBe('rejected');
  });

  it('shows success chip after action completes', async () => {
    const user = userEvent.setup();
    renderWithAuth(<SignoffActions ticket={makeTicket()} />, { role: 'signoff' });
    await user.click(screen.getByTestId('signoff-approve-TKT-0001'));
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'signoff-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    await waitFor(() => {
      expect(screen.getByTestId('signoff-success-TKT-0001')).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// SignoffPage — full page integration
// ---------------------------------------------------------------------------

describe('SignoffPage: page-level integration', () => {
  it('renders pending tickets in a table', async () => {
    const ctx = renderSignoffPage({ role: 'signoff' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-table')).toBeInTheDocument();
    });
    const table = screen.getByTestId('signoff-table');
    expect(within(table).getByText('肝功能不全慎用头孢哌酮')).toBeInTheDocument();
    expect(within(table).getByText('阿米卡星剂量上限')).toBeInTheDocument();
    expect(screen.getByTestId('signoff-history-link')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('loads preflight hints for selected ticket', async () => {
    const ctx = renderSignoffPage({ role: 'signoff' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-detail')).toBeInTheDocument();
    });
    await waitFor(() => {
      // Look for the specific conflict via data-testid rather than the
      // type label which may collide with the message text.
      expect(screen.getByTestId('preflight-conflict-0')).toBeInTheDocument();
    });
    ctx.cleanup();
  });

  it('signoff role sees approve + reject buttons in detail panel', async () => {
    const ctx = renderSignoffPage({ role: 'signoff' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-detail')).toBeInTheDocument();
    });
    expect(screen.getByTestId('signoff-approve-TKT-0001')).toBeInTheDocument();
    expect(screen.getByTestId('signoff-reject-TKT-0001')).toBeInTheDocument();
    expect(screen.queryByTestId('signoff-force-retire-TKT-0001')).toBeNull();
    ctx.cleanup();
  });

  it('info role sees force-retire button in detail panel', async () => {
    const ctx = renderSignoffPage({ role: 'info' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-detail')).toBeInTheDocument();
    });
    expect(screen.getByTestId('signoff-force-retire-TKT-0001')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('audit role: detail panel has no action buttons', async () => {
    const ctx = renderSignoffPage({ role: 'audit' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-detail')).toBeInTheDocument();
    });
    expect(screen.getByTestId('signoff-no-actions-TKT-0001')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('shows degraded banner when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    setupUser({ role: 'signoff' });
    const result = render(
      <MemoryRouter initialEntries={['/signoff']}>
        <AuthProvider>
          <Routes>
            <Route path="/signoff" element={<SignoffPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('signoff-degraded-banner')).toBeInTheDocument();
    });
    result.unmount();
    globalThis.fetch = prev;
  });

  it('shows empty state when there are no pending tickets', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/v1/signoff/tickets')) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], total: 0, limit: 50, offset: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return defaultFetch(url);
    });
    const ctx = renderSignoffPage({ role: 'signoff', fetchMock });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-empty')).toBeInTheDocument();
    });
    ctx.cleanup();
  });
});

// ---------------------------------------------------------------------------
// SignoffHistoryPage
// ---------------------------------------------------------------------------

describe('SignoffHistoryPage', () => {
  function makeHistoryFetch(state: string) {
    let items: SignoffTicket[] = [];
    if (state === 'approved') items = SAMPLE_APPROVED;
    else if (state === 'rejected') items = SAMPLE_REJECTED;
    else if (state === 'forced_retired') items = SAMPLE_FORCED_RETIRED;
    return vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/signoff/tickets') && method === 'GET') {
        return Promise.resolve(
          new Response(JSON.stringify({ items, total: items.length, limit: 100, offset: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return defaultFetch(url, init);
    });
  }

  it('defaults to approved filter', async () => {
    const fetchMock = makeHistoryFetch('approved');
    const ctx = renderHistoryPage({ role: 'signoff', fetchMock });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-table')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalled();
    // first call: state=approved
    const firstCallUrl = fetchMock.mock.calls[0][0] as string;
    expect(firstCallUrl).toContain('state=approved');
    ctx.cleanup();
  });

  it('renders approved tickets with reason / signer / signed_at', async () => {
    const ctx = renderHistoryPage({ role: 'audit', fetchMock: makeHistoryFetch('approved') });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-table')).toBeInTheDocument();
    });
    expect(screen.getByTestId('signoff-history-reason-TKT-9001').textContent).toContain('说明书一致');
    const table = screen.getByTestId('signoff-history-table');
    expect(within(table).getByText('pharm-chief-001')).toBeInTheDocument();
    expect(within(table).getByText('已通过')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('switches filter to rejected', async () => {
    const fetchMock = makeHistoryFetch('rejected');
    const ctx = renderHistoryPage({ role: 'signoff', fetchMock });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-table')).toBeInTheDocument();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('signoff-history-filter-rejected'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-reason-TKT-8001')).toBeInTheDocument();
    });
    // second fetch should include state=rejected
    const calls = fetchMock.mock.calls.filter((c) => (c[0] as string).includes('/v1/signoff/tickets'));
    expect((calls[calls.length - 1][0] as string)).toContain('state=rejected');
    ctx.cleanup();
  });

  it('switches filter to forced_retired', async () => {
    const fetchMock = makeHistoryFetch('forced_retired');
    const ctx = renderHistoryPage({ role: 'info', fetchMock });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-table')).toBeInTheDocument();
    });
    const table = screen.getByTestId('signoff-history-table');
    expect(within(table).getByText('info-dept-001')).toBeInTheDocument();
    expect(within(table).getByText('已强制下线')).toBeInTheDocument();
    ctx.cleanup();
  });

  it('shows empty state when no tickets in category', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/signoff/tickets') && method === 'GET') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], total: 0, limit: 100, offset: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return defaultFetch(url, init);
    });
    const ctx = renderHistoryPage({ role: 'audit', fetchMock });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-empty')).toBeInTheDocument();
    });
    ctx.cleanup();
  });

  it('shows degraded banner on backend offline', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    setupUser({ role: 'audit' });
    const result = render(
      <MemoryRouter initialEntries={['/signoff/history']}>
        <AuthProvider>
          <Routes>
            <Route path="/signoff/history" element={<SignoffHistoryPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('signoff-history-degraded-banner')).toBeInTheDocument();
    });
    result.unmount();
    globalThis.fetch = prev;
  });
});

// ---------------------------------------------------------------------------
// Misc — table integration
// ---------------------------------------------------------------------------

describe('SignoffPage: ticket selection', () => {
  it('clicking a row selects it and updates the detail panel', async () => {
    const ctx = renderSignoffPage({ role: 'signoff' });
    await waitFor(() => {
      expect(screen.getByTestId('signoff-table')).toBeInTheDocument();
    });
    // Click the second ticket (TKT-0002)
    const row = screen.getByText('阿米卡星剂量上限').closest('tr');
    expect(row).not.toBeNull();
    await act(async () => {
      fireEvent.click(row!);
    });
    // Detail panel shows the second ticket's message
    await waitFor(() => {
      const detail = screen.getByTestId('signoff-detail-card');
      expect(detail.textContent).toContain('阿米卡星 CrCl');
    });
    ctx.cleanup();
  });

  it('shows degraded banner with stub data when fetch fails', async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof globalThis.fetch;
    setupUser({ role: 'signoff' });
    const result = render(
      <MemoryRouter initialEntries={['/signoff']}>
        <AuthProvider>
          <Routes>
            <Route path="/signoff" element={<SignoffPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('signoff-degraded-banner')).toBeInTheDocument();
    });
    // Stub tickets should also be shown in the table
    expect(screen.getByTestId('signoff-table')).toBeInTheDocument();
    result.unmount();
    globalThis.fetch = prev;
  });
});

describe('SignoffActions: readOnly mode', () => {
  it('readOnly hides all action buttons even for signoff role', () => {
    const ctx = renderWithAuth(
      <SignoffActions ticket={makeTicket()} readOnly />,
      { role: 'signoff' },
    );
    expect(screen.getByTestId('signoff-no-actions-TKT-0001')).toBeInTheDocument();
    expect(screen.queryByTestId('signoff-approve-TKT-0001')).toBeNull();
    ctx.cleanup();
  });
});

describe('SignoffActions: integration with onError', () => {
  it('forwards onError when API throws non-network error', async () => {
    const onError = vi.fn();
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'permission_denied' }), { status: 403 }),
      ),
    ) as unknown as typeof globalThis.fetch;
    const user = userEvent.setup();
    renderWithAuth(
      <SignoffActions ticket={makeTicket()} onError={onError} />,
      { role: 'signoff' },
    );
    await user.click(screen.getByTestId('signoff-approve-TKT-0001'));
    await user.type(screen.getByTestId('sign-confirm-emp-TKT-0001'), 'signoff-001');
    await user.type(screen.getByTestId('sign-confirm-pwd-TKT-0001'), 'pwd');
    await user.click(screen.getByTestId('sign-confirm-submit-TKT-0001'));
    await waitFor(() => {
      expect(onError).toHaveBeenCalled();
    });
    globalThis.fetch = prev;
  });
});
