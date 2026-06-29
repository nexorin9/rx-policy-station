/**
 * Task #36 — 适配器状态监控面板单元 + 端到端测试
 *
 * 覆盖范围（与 task.json #36 steps 对齐）：
 *  - UnpushedAlert:   unpushedRules=0 不渲染；>0 渲染红色 banner + Badge + 上下文文案
 *  - AdapterRegisterForm: 必填校验、protocol 下拉白名单、credentials_ref 引用前缀校验、
 *                        enable 复选框默认勾选、成功调 onSubmit
 *  - HeartbeatButton: 点击调 POST heartbeat；成功后回调 onSuccess；cooldown 5s 内再点被拒
 *  - AdaptersPage:
 *      ① 列表渲染 + 状态徽标（online/degraded/offline/disabled 颜色区分）
 *      ② 状态面板指标卡（5 列）+ UnpushedAlert 红色告警（unpushed_rules=3）
 *      ③ 注册表单提交 → POST /adapters + reload 列表
 *      ④ 心跳测试按钮 → POST /adapters/:id/heartbeat
 *      ⑤ 后端不可达：4 条 stub + 紫蓝提示条 + UnpushedAlert 仍可见
 *      ⑥ 排序：offline > degraded > online > disabled
 *      ⑦ 角色守卫：clinician 不能进入 /adapters（路由层不测，单测层仅渲染页面组件）
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { UnpushedAlert } from '../../components/UnpushedAlert';
import { AdapterRegisterForm } from '../../components/AdapterRegisterForm';
import { HeartbeatButton } from '../../components/HeartbeatButton';
import { AdaptersPage } from '../AdaptersPage';
import { AuthProvider } from '../../auth/AuthProvider';
import type {
  Adapter,
  AdapterStatus,
  AdapterStatusSummary,
  ListAdaptersResponse,
} from '../../types/adapter';

// --------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------

function makeAdapter(
  id: string,
  vendor: string,
  status: AdapterStatus,
  overrides: Partial<Adapter> = {},
): Adapter {
  const now = Date.now();
  const hb =
    status === 'online'
      ? new Date(now - 60_000).toISOString()
      : status === 'degraded'
        ? new Date(now - 11 * 60_000).toISOString()
        : status === 'disabled'
          ? new Date(now - 24 * 60_000).toISOString()
          : null;
  return {
    id,
    vendor,
    protocol: 'fhir',
    endpoint: `http://${vendor}.local:4011/fhir/MedicationRequest`,
    credentials_ref: `vault://${vendor}/token`,
    last_heartbeat: hb,
    last_pulled_version: status === 'online' ? 'f1e7b9...c83a' : null,
    status,
    derived_status: status,
    enabled: status !== 'disabled',
    created_at: '2026-01-08T00:00:00Z',
    updated_at: '2026-06-01T03:00:00Z',
    ...overrides,
  };
}

const ADAPTERS: Adapter[] = [
  makeAdapter('ADP-0001', 'his-east-1', 'online'),
  makeAdapter('ADP-0002', 'his-west-2', 'degraded'),
  makeAdapter('ADP-0003', 'audit-archive', 'offline'),
  makeAdapter('ADP-0004', 'pilot-mock', 'disabled'),
];

const STATUS: AdapterStatusSummary = {
  total: ADAPTERS.length,
  online: 1,
  degraded: 1,
  offline: 1,
  disabled: 1,
  unpushed_rules: 3,
  by_protocol: { fhir: 4, proprietary: 0, hl7v2: 0, webhook: 0 },
  generated_at: new Date().toISOString(),
};

function makeAdapterListResponse(adapters: Adapter[] = ADAPTERS): ListAdaptersResponse {
  return { adapters };
}

// --------------------------------------------------------------------------
// Global fetch mock
// --------------------------------------------------------------------------

let fetchMock: ReturnType<typeof vi.fn>;

function installFetchMock(): ReturnType<typeof vi.fn> {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function queueFetchOk(...bodies: unknown[]): void {
  if (bodies.length === 0) return;
  for (const body of bodies) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    });
  }
}

function queueFetchError(status: number, message: string): void {
  fetchMock.mockResolvedValueOnce({
    ok: false,
    status,
    text: async () => JSON.stringify({ error: 'ERR', message }),
  });
}

function queueFetchNetworkError(message = 'Failed to fetch'): void {
  fetchMock.mockRejectedValueOnce(new TypeError(message));
}

function fetchUrls(): string[] {
  return fetchMock.mock.calls.map((c) => c[0] as string);
}

function lastFetchMethod(): string {
  const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  return (last?.[1] as RequestInit | undefined)?.method ?? 'GET';
}

function lastFetchBody(): unknown {
  const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  const init = last?.[1] as RequestInit | undefined;
  if (!init || !init.body) return null;
  try {
    return JSON.parse(String(init.body));
  } catch {
    return init.body;
  }
}

beforeEach(() => {
  const ls =
    typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : (globalThis as { localStorage?: Storage }).localStorage ?? null;
  ls?.setItem(
    'rxps.auth.user',
    JSON.stringify({
      employeeId: 'info-001',
      displayName: '测试信息科',
      role: 'info',
      loggedInAt: new Date().toISOString(),
    }),
  );
  installFetchMock();
});

// --------------------------------------------------------------------------
// UnpushedAlert
// --------------------------------------------------------------------------

describe('UnpushedAlert', () => {
  it('renders nothing when unpushedRules is 0', () => {
    const { container } = render(<UnpushedAlert unpushedRules={0} onlineCount={2} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders red banner with badge when unpushedRules > 0', () => {
    render(<UnpushedAlert unpushedRules={3} onlineCount={2} totalActiveRules={50} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/未下发规则告警/);
    expect(within(alert).getAllByText('3').length).toBeGreaterThanOrEqual(1);
    expect(alert).toHaveTextContent(/当前在线适配器 2 个/);
    expect(alert).toHaveTextContent(/active 规则 50 条/);
  });

  it('omits context line when only onlineCount is provided', () => {
    render(<UnpushedAlert unpushedRules={1} onlineCount={1} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/当前在线适配器 1 个/);
    expect(alert).not.toHaveTextContent(/active 规则 \d+/);
  });
});

// --------------------------------------------------------------------------
// AdapterRegisterForm
// --------------------------------------------------------------------------

describe('AdapterRegisterForm', () => {
  it('validates required fields and never calls onSubmit', async () => {
    const onSubmit = vi.fn();
    render(<AdapterRegisterForm onSubmit={onSubmit} />);
    await userEvent.click(screen.getByTestId('adapter-register-submit'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/请填写厂商标识/)).toBeInTheDocument();
    expect(screen.getByText(/请填写接入端点 URL/)).toBeInTheDocument();
  });

  it('rejects endpoint without http(s)://', async () => {
    const onSubmit = vi.fn();
    render(<AdapterRegisterForm onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId('adapter-vendor-input'), 'his-test');
    await userEvent.type(screen.getByTestId('adapter-endpoint-input'), 'ftp://bad');
    await userEvent.click(screen.getByTestId('adapter-register-submit'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/端点 URL 必须以 http/)).toBeInTheDocument();
  });

  it('rejects credentials_ref that is not vault:// or file://', async () => {
    const onSubmit = vi.fn();
    render(<AdapterRegisterForm onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId('adapter-vendor-input'), 'his-test');
    await userEvent.type(screen.getByTestId('adapter-endpoint-input'), 'http://x/fhir');
    await userEvent.type(screen.getByTestId('adapter-credentials-input'), 'plaintext-token');
    await userEvent.click(screen.getByTestId('adapter-register-submit'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/凭证引用必须以 vault/)).toBeInTheDocument();
  });

  it('accepts a vault:// reference and submits the payload', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AdapterRegisterForm onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId('adapter-vendor-input'), 'his-east-1');
    await userEvent.selectOptions(screen.getByTestId('adapter-protocol-select'), 'proprietary');
    await userEvent.type(
      screen.getByTestId('adapter-endpoint-input'),
      'http://his.local:4012/proprietary/order',
    );
    await userEvent.type(screen.getByTestId('adapter-credentials-input'), 'vault://his-east-1/token');

    // disable the checkbox → ensure enabled=false is sent
    await userEvent.click(screen.getByTestId('adapter-enabled-checkbox'));

    await userEvent.click(screen.getByTestId('adapter-register-submit'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const arg = onSubmit.mock.calls[0][0];
    expect(arg).toEqual({
      vendor: 'his-east-1',
      protocol: 'proprietary',
      endpoint: 'http://his.local:4012/proprietary/order',
      credentials_ref: 'vault://his-east-1/token',
      enabled: false,
    });
  });

  it('shows externalError returned from backend (e.g. ADAPTER_EXISTS)', () => {
    render(
      <AdapterRegisterForm
        onSubmit={() => undefined}
        externalError="adapter with same (vendor, protocol, endpoint) already exists"
      />,
    );
    const alert = screen.getByTestId('adapter-register-error');
    expect(alert).toHaveTextContent(/already exists/);
  });

  it('disables submit button when busy=true', () => {
    render(<AdapterRegisterForm onSubmit={() => undefined} busy />);
    const btn = screen.getByTestId('adapter-register-submit');
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/注册中/);
  });
});

// --------------------------------------------------------------------------
// HeartbeatButton
// --------------------------------------------------------------------------

describe('HeartbeatButton', () => {
  it('calls POST /v1/adapters/:id/heartbeat and renders success message', async () => {
    const updated = makeAdapter('ADP-0001', 'his-east-1', 'online');
    queueFetchOk({ adapter: updated });
    const onSuccess = vi.fn();
    render(<HeartbeatButton adapterId="ADP-0001" adapterVendor="his-east-1" onSuccess={onSuccess} />);
    await userEvent.click(screen.getByTestId('heartbeat-btn-ADP-0001'));

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    const url = fetchUrls().slice(-1)[0];
    expect(url).toMatch(/\/adapters\/ADP-0001\/heartbeat$/);
    expect(lastFetchMethod()).toBe('POST');
    expect(onSuccess.mock.calls[0][0].id).toBe('ADP-0001');

    expect(screen.getByTestId('heartbeat-ok-ADP-0001')).toHaveTextContent(/his-east-1 心跳已更新/);
  });

  it('shows an error when the API fails', async () => {
    queueFetchError(503, 'service unavailable');
    render(<HeartbeatButton adapterId="ADP-0001" adapterVendor="his-east-1" />);
    await userEvent.click(screen.getByTestId('heartbeat-btn-ADP-0001'));
    await waitFor(() =>
      expect(screen.getByTestId('heartbeat-error-ADP-0001')).toHaveTextContent(/心跳失败/),
    );
  });

  it('enters cooldown after a successful heartbeat (button text changes)', async () => {
    queueFetchOk({ adapter: makeAdapter('ADP-0001', 'his-east-1', 'online') });
    render(<HeartbeatButton adapterId="ADP-0001" adapterVendor="his-east-1" />);
    await userEvent.click(screen.getByTestId('heartbeat-btn-ADP-0001'));
    await waitFor(() =>
      expect(screen.getByTestId('heartbeat-ok-ADP-0001')).toBeInTheDocument(),
    );
    // The button should be disabled because of cooldown
    expect(screen.getByTestId('heartbeat-btn-ADP-0001')).toBeDisabled();
  });
});

// --------------------------------------------------------------------------
// AdaptersPage — list + status panel
// --------------------------------------------------------------------------

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/adapters']}>
      <AuthProvider>
        <AdaptersPage />
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('AdaptersPage — list render + status badges', () => {
  it('renders all adapters with status badges (颜色区分) + 5 metric cards', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('his-east-1')).toBeInTheDocument();
    });

    // 5 metric cards: 总适配器 / 在线 / 降级 / 离线 / 已停用
    expect(screen.getByText('总适配器')).toBeInTheDocument();
    expect(screen.getAllByText('在线').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('降级').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('离线').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('已停用').length).toBeGreaterThanOrEqual(1);

    // Row-level status badge verification (scope to row to disambiguate from metric cards)
    const table = screen.getByTestId('adapters-table');
    const onlineRow = screen.getByText('his-east-1').closest('tr') as HTMLElement;
    expect(within(table).getByText('his-east-1')).toBeInTheDocument();
    expect(within(onlineRow).getAllByText('在线').length).toBeGreaterThanOrEqual(1);

    const degradedRow = screen.getByText('his-west-2').closest('tr') as HTMLElement;
    expect(within(degradedRow).getAllByText('降级').length).toBeGreaterThanOrEqual(1);

    const offlineRow = screen.getByText('audit-archive').closest('tr') as HTMLElement;
    expect(within(offlineRow).getAllByText('离线').length).toBeGreaterThanOrEqual(1);

    const disabledRow = screen.getByText('pilot-mock').closest('tr') as HTMLElement;
    expect(within(disabledRow).getAllByText('已停用').length).toBeGreaterThanOrEqual(1);
  });

  it('shows red UnpushedAlert when status.unpushed_rules > 0', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('unpushed-alert')).toBeInTheDocument();
    });
    const alert = screen.getByTestId('unpushed-alert');
    expect(alert).toHaveTextContent(/未成功推送到任一在线适配器/);
    expect(within(alert).getAllByText('3').length).toBeGreaterThanOrEqual(1);
  });

  it('hides UnpushedAlert when status.unpushed_rules = 0', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: { ...STATUS, unpushed_rules: 0 } });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('his-east-1')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('unpushed-alert')).not.toBeInTheDocument();
  });

  it('sorts adapters: offline > degraded > online > disabled', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('audit-archive')).toBeInTheDocument();
    });
    const table = screen.getByTestId('adapters-table');
    const dataRows = Array.from(table.querySelectorAll('tbody tr'));
    const vendorCells = dataRows.map((r) => r.querySelector('td')?.textContent ?? '');
    expect(vendorCells[0]).toMatch(/audit-archive/);
    expect(vendorCells[vendorCells.length - 1]).toMatch(/pilot-mock/);
  });
});

describe('AdaptersPage — registration flow', () => {
  it('opens the register form and submits to POST /adapters', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();

    await waitFor(() => expect(screen.getByText('his-east-1')).toBeInTheDocument());

    await userEvent.click(screen.getByTestId('adapters-toggle-register'));

    await userEvent.type(screen.getByTestId('adapter-vendor-input'), 'his-new');
    await userEvent.selectOptions(screen.getByTestId('adapter-protocol-select'), 'hl7v2');
    await userEvent.type(
      screen.getByTestId('adapter-endpoint-input'),
      'http://his-new.local:4015/hl7',
    );
    await userEvent.type(screen.getByTestId('adapter-credentials-input'), 'vault://his-new/token');

    // POST /adapters response + the 2 reload fetches
    queueFetchOk(
      { adapter: makeAdapter('ADP-9999', 'his-new', 'online', { protocol: 'hl7v2' }) },
      makeAdapterListResponse(),
      { status: STATUS },
    );

    await userEvent.click(screen.getByTestId('adapter-register-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('adapter-register-ok')).toBeInTheDocument();
    });
    expect(screen.getByTestId('adapter-register-ok')).toHaveTextContent(/已注册 his-new/);

    // Verify the POST body shape: find the first call to /adapters with POST
    const postCalls = fetchMock.mock.calls.filter((c) => {
      const url = c[0] as string;
      const init = c[1] as RequestInit | undefined;
      return /\/adapters$/.test(url) && init?.method === 'POST';
    });
    expect(postCalls.length).toBeGreaterThanOrEqual(1);
    const postInit = postCalls[0][1] as RequestInit;
    // postInit.body is the JSON string passed via fetch init
    const body = JSON.parse(String(postInit.body ?? '{}'));
    expect(body).toEqual({
      vendor: 'his-new',
      protocol: 'hl7v2',
      endpoint: 'http://his-new.local:4015/hl7',
      credentials_ref: 'vault://his-new/token',
      enabled: true,
      actor: 'info-001',
    });
  });

  it('surfaces backend ADAPTER_EXISTS as inline form error', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();
    await waitFor(() => expect(screen.getByText('his-east-1')).toBeInTheDocument());

    await userEvent.click(screen.getByTestId('adapters-toggle-register'));
    await userEvent.type(screen.getByTestId('adapter-vendor-input'), 'his-east-1');
    await userEvent.type(
      screen.getByTestId('adapter-endpoint-input'),
      'http://his-east-1.local:4011/fhir/MedicationRequest',
    );

    queueFetchError(409, 'adapter with same (vendor, protocol, endpoint) already exists');

    await userEvent.click(screen.getByTestId('adapter-register-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('adapter-register-error')).toHaveTextContent(/already exists/);
    });
  });
});

describe('AdaptersPage — heartbeat action', () => {
  it('clicking 心跳测试 calls POST /v1/adapters/:id/heartbeat', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();

    await waitFor(() => expect(screen.getByText('his-east-1')).toBeInTheDocument());

    const btn = screen.getByTestId('heartbeat-btn-ADP-0001');
    // Heartbeat POST response + 2 reload GETs (onSuccess triggers reload)
    queueFetchOk(
      { adapter: makeAdapter('ADP-0001', 'his-east-1', 'online') },
      makeAdapterListResponse(),
      { status: STATUS },
    );
    await userEvent.click(btn);

    await waitFor(() => {
      const urls = fetchUrls();
      const heartbeat = urls.find((u) => /\/adapters\/ADP-0001\/heartbeat$/.test(u));
      expect(heartbeat).toBeDefined();
      // Find the POST init matching the heartbeat URL
      const heartbeatCall = fetchMock.mock.calls.find(
        (c) => /\/adapters\/ADP-0001\/heartbeat$/.test(c[0] as string),
      );
      expect((heartbeatCall?.[1] as RequestInit | undefined)?.method).toBe('POST');
    });
  });
});

describe('AdaptersPage — degraded / network errors', () => {
  it('falls back to stub adapters and shows stub notice when backend is unreachable', async () => {
    queueFetchNetworkError('Failed to fetch');
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('adapters-stub-notice')).toBeInTheDocument();
    });
    expect(screen.getByTestId('adapters-stub-notice')).toHaveTextContent(/后端不可达/);
    expect(screen.getByText('his-east-1')).toBeInTheDocument();
    expect(screen.getByTestId('unpushed-alert')).toBeInTheDocument();
  });

  it('shows red banner for 5xx errors', async () => {
    // First fetch (GET /adapters) → 500; second (GET /adapters/status) → 200.
    // The page should show the red banner for the failed fetch while keeping
    // the metric cards from the successful status fetch.
    queueFetchError(500, 'HTTP 500 internal error');
    queueFetchOk({ status: STATUS });
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('adapters-error')).toBeInTheDocument();
    });
    // The error banner surfaces the transformed 500 message (use testid to disambiguate from UnpushedAlert).
    // Note: summarizeError() normalizes "HTTP 5xx ..." → "后端服务异常".
    const banner = screen.getByTestId('adapters-error');
    expect(banner).toHaveTextContent(/后端服务异常/);
    // While we are showing a degraded status card, the metric cards from the
    // successful /adapters/status call should still render.
    expect(screen.getByText('在线')).toBeInTheDocument();
  });

  it('reload button triggers re-fetch after success', async () => {
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    renderPage();
    await waitFor(() => expect(screen.getByText('his-east-1')).toBeInTheDocument());

    const before = fetchMock.mock.calls.length;
    queueFetchOk(makeAdapterListResponse(), { status: STATUS });
    fireEvent.click(screen.getByTestId('adapters-reload'));

    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    });
  });
});

describe('AdaptersPage — empty state', () => {
  it('renders the empty-state CTA when there are zero adapters', async () => {
    queueFetchOk(
      { adapters: [] },
      {
        status: {
          ...STATUS,
          total: 0,
          online: 0,
          degraded: 0,
          offline: 0,
          disabled: 0,
          unpushed_rules: 0,
        },
      },
    );
    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/尚未注册适配器/)).toBeInTheDocument();
    });
    const ctas = screen.getAllByRole('button', { name: /注册新适配器/ });
    expect(ctas.length).toBeGreaterThanOrEqual(1);
  });
});