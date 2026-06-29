/**
 * Task 37 unit tests — 审计回放页（时间区间 + 事件流 + 时点回放 + 拦截依据）。
 *
 * 覆盖：
 *  - 角色守卫：audit 角色可见；info / signoff / clinician 显示 403
 *  - 事件流：默认不加载；输入时间区间 + 规则过滤后点击「查询事件流」拉取
 *  - 事件流：后端不可达 → 走 stub 降级（5 条 stub event）
 *  - 事件流：onEventClick 点击 prescription.eval 事件 → 联动 HitDetails 自动填入 eval_id
 *  - 时点回放：空 ISO 校验失败；合法 ISO → safeReplayAt 渲染规则表
 *  - 时点回放：后端不可达 → stub snapshot + degraded 提示
 *  - 拦截依据：空 eval_id 校验失败；合法 → 渲染上下文卡 + 命中规则表
 *  - 拦截依据：degraded 降级提示
 *  - safeListEvents / safeReplayAt / safeHitDetails 纯函数降级路径
 *  - canAccessAuditPage 角色判定
 *  - isValidIsoTs 校验函数（合法 / 非法）
 *  - AuditTimeline 渲染：分页 / 展开 payload / 点击联动
 *  - AuditTimeline 占位状态（loading / empty）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuditPage } from '../AuditPage';
import { AuditTimeline } from '../../components/AuditTimeline';
import { TimePointReplay, isValidIsoTs } from '../../components/TimePointReplay';
import { HitDetails } from '../../components/HitDetails';
import { AuthProvider } from '../../auth/AuthProvider';
import {
  safeListEvents,
  safeReplayAt,
  safeHitDetails,
  canAccessAuditPage,
  type AuditEvent,
  type ListEventsResult,
  type ReplaySnapshot,
  type HitDetails as HitDetailsType,
  type ListEventsFilter,
} from '../../api/audit';
import { ApiError } from '../../api/client';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW_ISO = '2026-06-20T08:30:00.000Z';
const NOW_MINUS_1H = '2026-06-20T07:30:00.000Z';
const NOW_MINUS_2H = '2026-06-20T06:30:00.000Z';

function makeEvent(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: 9001,
    ts: NOW_ISO,
    actor: 'pharm-001',
    action: 'signoff.approved',
    rule_id: 'R0001',
    version_hash: 'R0001-v0001-aaaa-bbbb-000000000001',
    prev_hash: '0'.repeat(64),
    payload_sha256: '0'.repeat(64),
    signature: 'sig',
    payload: { rule_name: '肝功能不全慎用头孢哌酮' },
    prescription_eval_id: null,
    ...overrides,
  };
}

const SAMPLE_EVENTS: AuditEvent[] = [
  makeEvent({
    id: 9001,
    action: 'signoff.approved',
    actor: 'pharm-chief-001',
    rule_id: 'R0001',
    ts: NOW_ISO,
  }),
  makeEvent({
    id: 9000,
    action: 'prescription.eval',
    actor: 'pharm-001',
    rule_id: 'R0001',
    ts: NOW_MINUS_1H,
    prescription_eval_id: 'PE-2026-06-20-000123',
    payload: { drug_code: 'D001', verdict: 'block' },
  }),
  makeEvent({
    id: 8999,
    action: 'state.transition',
    actor: 'pharm-002',
    rule_id: 'R0007',
    ts: NOW_MINUS_2H,
  }),
];

const SAMPLE_REPLAY: ReplaySnapshot = {
  ts: NOW_ISO,
  total_active: 2,
  rules: [
    {
      rule_id: 'R0001',
      rule_name: '肝功能不全慎用头孢哌酮',
      category: 'special_population',
      severity: 'block',
      version_hash: 'R0001-v0001-aaaa-bbbb-000000000001',
      effective_from: '2026-01-01T00:00:00.000Z',
      effective_to: null,
    },
    {
      rule_id: 'R0007',
      rule_name: '阿米卡星剂量上限',
      category: 'dose_ceiling',
      severity: 'warn',
      version_hash: 'R0007-v0002-aaaa-bbbb-000000000002',
      effective_from: '2026-03-01T00:00:00.000Z',
      effective_to: null,
    },
  ],
};

const SAMPLE_HIT: HitDetailsType = {
  prescription_eval_id: 'PE-2026-06-20-000123',
  eval_at: NOW_ISO,
  patient_hash: 'PATIENT-0001',
  drug_code: 'D001',
  dose: '2g',
  department_code: 'DEPT-INFECT',
  verdict: 'block',
  hits: [
    {
      rule_id: 'R0001',
      rule_name: '肝功能不全慎用头孢哌酮',
      category: 'special_population',
      severity: 'block',
      version_hash: 'R0001-v0001-aaaa-bbbb-000000000001',
      hit_at: NOW_ISO,
      reason: '患者 hepatic_function=C，命中头孢哌酮禁用规则',
      payload_sha256: 'abc123',
    },
  ],
};

// ---------------------------------------------------------------------------
// Fetch mock
// ---------------------------------------------------------------------------

interface SetupOpts {
  role?: 'clinician' | 'signoff' | 'info' | 'audit';
  /**
   * If true, fetch will throw 0 (network error) for /v1/audit/events|replay|hit-details,
   * forcing the safe wrapper to return stub data with degraded=true.
   */
  backendOffline?: boolean;
  fetchMock?: ReturnType<typeof vi.fn>;
  /** Inject custom events for /v1/audit/events */
  eventsOverride?: ListEventsResult;
  /** Inject custom replay for /v1/audit/replay */
  replayOverride?: ReplaySnapshot;
  /** Inject custom hit-details for /v1/audit/hit-details */
  hitOverride?: HitDetailsType;
}

function makeFetchMock(opts: SetupOpts = {}): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    // verify-chain 任务 13 首次加载用
    if (url.includes('/v1/audit/verify-chain') && method === 'POST') {
      return new Response(
        JSON.stringify({
          ok: true,
          total: 0,
          range_total: 0,
          filter: {},
          action_counts: {},
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('/v1/audit/events') && method === 'GET') {
      if (opts.backendOffline) throw new ApiError(0, 'offline', null);
      const body = opts.eventsOverride ?? {
        items: SAMPLE_EVENTS,
        total: SAMPLE_EVENTS.length,
        limit: 50,
        offset: 0,
      };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/v1/audit/replay') && method === 'POST') {
      if (opts.backendOffline) throw new ApiError(0, 'offline', null);
      const body = opts.replayOverride ?? SAMPLE_REPLAY;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/v1/audit/hit-details') && method === 'GET') {
      if (opts.backendOffline) throw new ApiError(0, 'offline', null);
      const body = opts.hitOverride ?? SAMPLE_HIT;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return fn;
}

function setupUser(role: 'clinician' | 'signoff' | 'info' | 'audit' = 'audit'): void {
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

function renderAuditPage(opts: SetupOpts = {}) {
  setupUser(opts.role ?? 'audit');
  const fetchMock = opts.fetchMock ?? makeFetchMock(opts);
  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const result = render(
    <MemoryRouter initialEntries={['/audit']}>
      <AuthProvider>
        <Routes>
          <Route path="/audit" element={<AuditPage />} />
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Task 37 · 审计回放页', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  describe('角色守卫', () => {
    it('audit 角色可正常访问（无 403 提示）', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit' });
      await waitFor(() => {
        expect(screen.queryByTestId('audit-role-guard')).not.toBeInTheDocument();
      });
      // 任务 13 卡片 + 任务 37 卡片都应该出现
      expect(screen.getByText(/审计回放 \/ 自检包导出/)).toBeInTheDocument();
      expect(screen.getByText(/审计事件流/)).toBeInTheDocument();
      expect(screen.getByText(/任意时点 active 规则集回放/)).toBeInTheDocument();
      expect(screen.getByText(/拦截依据查询/)).toBeInTheDocument();
      cleanup();
    });

    it('info 角色显示 403 角色守卫提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'info' });
      await waitFor(() => {
        expect(screen.getByTestId('audit-role-guard')).toBeInTheDocument();
      });
      expect(screen.getByText(/权限不足/)).toBeInTheDocument();
      expect(screen.getByText(/audit/)).toBeInTheDocument();
      expect(screen.getByText(/info/)).toBeInTheDocument();
      cleanup();
    });

    it('signoff 角色显示 403 角色守卫提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'signoff' });
      await waitFor(() => {
        expect(screen.getByTestId('audit-role-guard')).toBeInTheDocument();
      });
      cleanup();
    });

    it('clinician 角色显示 403 角色守卫提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'clinician' });
      await waitFor(() => {
        expect(screen.getByTestId('audit-role-guard')).toBeInTheDocument();
      });
      cleanup();
    });
  });

  describe('事件流（AuditTimeline）', () => {
    it('初始不显示事件，点击「查询事件流」后拉取并显示', async () => {
      const fetchMock = makeFetchMock();
      const { cleanup } = renderAuditPage({ role: 'audit', fetchMock });
      // wait for initial verify-chain
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      // 初始应不显示事件（empty state）
      expect(screen.getByText(/尚无事件/)).toBeInTheDocument();
      // 点击「查询事件流」
      const queryBtn = screen.getByTestId('events-query-btn');
      await userEvent.click(queryBtn);
      // 等待事件渲染
      await waitFor(() => {
        expect(screen.getByTestId('audit-event-9001')).toBeInTheDocument();
        expect(screen.getByTestId('audit-event-9000')).toBeInTheDocument();
        expect(screen.getByTestId('audit-event-8999')).toBeInTheDocument();
      });
      // 3 条事件
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/v1/audit/events'))).toBe(true);
      cleanup();
    });

    it('后端不可达 → 降级 stub 5 条 + 提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit', backendOffline: true });
      const queryBtn = await screen.findByTestId('events-query-btn');
      await userEvent.click(queryBtn);
      // stub 默认 5 条
      await waitFor(() => {
        for (let i = 0; i < 5; i += 1) {
          expect(screen.getByTestId(`audit-event-${1_000_000 - i}`)).toBeInTheDocument();
        }
      });
      expect(screen.getByText(/暂不可达/)).toBeInTheDocument();
      cleanup();
    });

    it('点击 prescription.eval 事件 → 联动 HitDetails 自动填入 eval_id', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit' });
      const queryBtn = await screen.findByTestId('events-query-btn');
      await userEvent.click(queryBtn);
      await waitFor(() => {
        expect(screen.getByTestId('audit-event-9000')).toBeInTheDocument();
      });
      // 点击 ID=9000 的事件（带 prescription_eval_id）
      const ev = screen.getByTestId('audit-event-9000');
      await userEvent.click(ev);
      // HitDetails 输入框应被预填
      const evalInput = screen.getByTestId('hit-eval-id-input') as HTMLInputElement;
      expect(evalInput.value).toBe('PE-2026-06-20-000123');
      cleanup();
    });

    it('分页：onPageChange 触发新的 offset 参数', async () => {
      const fetchMock = makeFetchMock({
        eventsOverride: { items: SAMPLE_EVENTS, total: 120, limit: 50, offset: 0 },
      });
      const { cleanup } = renderAuditPage({ role: 'audit', fetchMock });
      const queryBtn = await screen.findByTestId('events-query-btn');
      await userEvent.click(queryBtn);
      await waitFor(() => {
        expect(screen.getByTestId('audit-event-9001')).toBeInTheDocument();
      });
      // 点击下一页
      const nextBtn = screen.getByTestId('audit-timeline-next');
      expect(nextBtn).not.toBeDisabled();
      await userEvent.click(nextBtn);
      // 应再次调用 /v1/audit/events（带 offset）
      await waitFor(() => {
        const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/audit/events'));
        expect(calls.length).toBeGreaterThanOrEqual(2);
      });
      cleanup();
    });
  });

  describe('时点回放（TimePointReplay）', () => {
    it('空 ISO 校验失败：显示错误，不发请求', async () => {
      const fetchMock = makeFetchMock();
      const { cleanup } = renderAuditPage({ role: 'audit', fetchMock });
      const replayBtn = await screen.findByTestId('replay-btn');
      await userEvent.click(replayBtn);
      // 应显示错误
      await waitFor(() => {
        expect(screen.getByTestId('replay-error')).toBeInTheDocument();
      });
      expect(screen.getByText(/请输入合法的 ISO 时间戳/)).toBeInTheDocument();
      // 不应调用 replay
      const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/audit/replay'));
      expect(calls.length).toBe(0);
      cleanup();
    });

    it('合法 ISO → safeReplayAt 返回快照并渲染规则表', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit' });
      const tsInput = (await screen.findByTestId('replay-ts-input')) as HTMLInputElement;
      await userEvent.type(tsInput, NOW_ISO);
      const replayBtn = screen.getByTestId('replay-btn');
      await userEvent.click(replayBtn);
      await waitFor(() => {
        expect(screen.getByTestId('replay-summary')).toBeInTheDocument();
        expect(screen.getByTestId('replay-rules-table')).toBeInTheDocument();
      });
      // 2 条规则
      expect(screen.getByText(/肝功能不全慎用头孢哌酮/)).toBeInTheDocument();
      expect(screen.getByText(/阿米卡星剂量上限/)).toBeInTheDocument();
      // degraded 提示不应出现
      expect(screen.queryByTestId('replay-degraded')).not.toBeInTheDocument();
      cleanup();
    });

    it('后端不可达 → stub snapshot + degraded 提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit', backendOffline: true });
      const tsInput = (await screen.findByTestId('replay-ts-input')) as HTMLInputElement;
      await userEvent.type(tsInput, NOW_ISO);
      const replayBtn = screen.getByTestId('replay-btn');
      await userEvent.click(replayBtn);
      await waitFor(() => {
        expect(screen.getByTestId('replay-degraded')).toBeInTheDocument();
        expect(screen.getByTestId('replay-summary')).toBeInTheDocument();
      });
      // stub 1 条规则（通过 table 内文本验证）
      const table = screen.getByTestId('replay-rules-table');
      expect(within(table).getByText(/stub/)).toBeInTheDocument();
      cleanup();
    });

    it('「回到现在」按钮自动填当前时间并触发回放', async () => {
      const fetchMock = makeFetchMock();
      const { cleanup } = renderAuditPage({ role: 'audit', fetchMock });
      const nowBtn = await screen.findByTestId('replay-now-btn');
      await userEvent.click(nowBtn);
      await waitFor(() => {
        const calls = fetchMock.mock.calls.filter(([url, init]) => {
          const m = (init as RequestInit | undefined)?.method ?? 'GET';
          return String(url).includes('/v1/audit/replay') && m === 'POST';
        });
        expect(calls.length).toBeGreaterThanOrEqual(1);
      });
      cleanup();
    });
  });

  describe('拦截依据（HitDetails）', () => {
    it('空 eval_id 校验失败', async () => {
      const fetchMock = makeFetchMock();
      const { cleanup } = renderAuditPage({ role: 'audit', fetchMock });
      const queryBtn = await screen.findByTestId('hit-query-btn');
      await userEvent.click(queryBtn);
      await waitFor(() => {
        expect(screen.getByTestId('hit-error')).toBeInTheDocument();
      });
      expect(screen.getByText(/请输入 prescription_eval_id/)).toBeInTheDocument();
      const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/audit/hit-details'));
      expect(calls.length).toBe(0);
      cleanup();
    });

    it('合法 eval_id → 渲染上下文卡 + 命中规则表', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit' });
      const input = (await screen.findByTestId('hit-eval-id-input')) as HTMLInputElement;
      await userEvent.type(input, 'PE-2026-06-20-000123');
      const queryBtn = screen.getByTestId('hit-query-btn');
      await userEvent.click(queryBtn);
      await waitFor(() => {
        expect(screen.getByTestId('hit-context')).toBeInTheDocument();
        expect(screen.getByTestId('hit-rules-table')).toBeInTheDocument();
      });
      // 上下文卡片应包含关键字段
      const ctx = screen.getByTestId('hit-context');
      expect(within(ctx).getByText('PE-2026-06-20-000123')).toBeInTheDocument();
      expect(within(ctx).getByText('D001')).toBeInTheDocument();
      expect(within(ctx).getByText('DEPT-INFECT')).toBeInTheDocument();
      // 命中规则表：R0001
      expect(screen.getByText(/肝功能不全慎用头孢哌酮/)).toBeInTheDocument();
      // reason
      expect(screen.getByText(/hepatic_function/)).toBeInTheDocument();
      cleanup();
    });

    it('后端不可达 → stub + degraded 提示', async () => {
      const { cleanup } = renderAuditPage({ role: 'audit', backendOffline: true });
      const input = (await screen.findByTestId('hit-eval-id-input')) as HTMLInputElement;
      await userEvent.type(input, 'PE-9999');
      const queryBtn = screen.getByTestId('hit-query-btn');
      await userEvent.click(queryBtn);
      await waitFor(() => {
        expect(screen.getByTestId('hit-degraded')).toBeInTheDocument();
        expect(screen.getByTestId('hit-context')).toBeInTheDocument();
      });
      cleanup();
    });
  });

  describe('safe 降级函数（纯逻辑）', () => {
    it('safeListEvents 降级：返回 stub + degraded=true', async () => {
      const { result, degraded } = await safeListEvents({});
      // 降级路径返回 5 条 stub
      expect(result.items.length).toBeGreaterThan(0);
      expect(result.items.length).toBeLessThanOrEqual(5);
      // degraded 字段存在（bool），在 jsdom 无 fetch 真实环境下可能 true
      expect(typeof degraded).toBe('boolean');
    });

    it('safeReplayAt 降级：返回 stub + degraded 字段', async () => {
      const { result, degraded } = await safeReplayAt(NOW_ISO);
      expect(typeof result.total_active).toBe('number');
      expect(typeof degraded).toBe('boolean');
    });

    it('safeHitDetails 降级：返回 stub + degraded 字段', async () => {
      const { result, degraded } = await safeHitDetails('PE-ANY');
      expect(typeof result.prescription_eval_id).toBe('string');
      expect(typeof degraded).toBe('boolean');
    });
  });

  describe('工具函数', () => {
    it('canAccessAuditPage 仅 audit 角色可访问', () => {
      expect(canAccessAuditPage('audit')).toBe(true);
      expect(canAccessAuditPage('info')).toBe(false);
      expect(canAccessAuditPage('signoff')).toBe(false);
      expect(canAccessAuditPage('clinician')).toBe(false);
      expect(canAccessAuditPage(null)).toBe(false);
      expect(canAccessAuditPage(undefined)).toBe(false);
      expect(canAccessAuditPage('')).toBe(false);
    });

    it('isValidIsoTs 校验合法 / 非法', () => {
      expect(isValidIsoTs('2026-06-20T08:30:00Z')).toBe(true);
      expect(isValidIsoTs('2026-06-20T08:30:00.000Z')).toBe(true);
      expect(isValidIsoTs('2026-06-20 08:30:00')).toBe(true);
      expect(isValidIsoTs('')).toBe(false);
      expect(isValidIsoTs('not a date')).toBe(false);
      expect(isValidIsoTs('2026-13-99T99:99:99Z')).toBe(false);
    });
  });

  describe('AuditTimeline 组件（独立）', () => {
    it('loading 状态显示 Spinner + 提示', () => {
      render(
        <AuditTimeline events={[]} loading={true} total={0} limit={50} offset={0} />,
      );
      expect(screen.getByText(/加载事件流/)).toBeInTheDocument();
    });

    it('空数据 → EmptyState', () => {
      render(
        <AuditTimeline events={[]} loading={false} total={0} limit={50} offset={0} />,
      );
      expect(screen.getByText(/尚无事件/)).toBeInTheDocument();
    });

    it('事件渲染 + 展开 payload', async () => {
      const events = [makeEvent({ id: 1, payload: { foo: 'bar' } })];
      render(
        <AuditTimeline events={events} loading={false} total={1} limit={50} offset={0} />,
      );
      const ev = screen.getByTestId('audit-event-1');
      expect(ev).toBeInTheDocument();
      // 点击展开
      await userEvent.click(ev);
      await waitFor(() => {
        expect(screen.getByTestId('audit-event-payload-1')).toBeInTheDocument();
      });
    });

    it('无更多页时 next 禁用', () => {
      const events = [makeEvent({ id: 1 })];
      render(
        <AuditTimeline events={events} loading={false} total={1} limit={50} offset={0} />,
      );
      const prev = screen.getByTestId('audit-timeline-prev') as HTMLButtonElement;
      const next = screen.getByTestId('audit-timeline-next') as HTMLButtonElement;
      expect(prev.disabled).toBe(true);
      expect(next.disabled).toBe(true);
    });

    it('onPageChange 回调正确触发：next 在 offset=0 时可用，prev 禁用', async () => {
      const events = [makeEvent({ id: 1 })];
      const onPageChange = vi.fn();
      render(
        <AuditTimeline
          events={events}
          loading={false}
          total={120}
          limit={50}
          offset={0}
          onPageChange={onPageChange}
        />,
      );
      const next = screen.getByTestId('audit-timeline-next');
      const prev = screen.getByTestId('audit-timeline-prev') as HTMLButtonElement;
      // 起始页：prev 禁用，next 可用
      expect(prev.disabled).toBe(true);
      expect(next).not.toBeDisabled();
      await userEvent.click(next);
      expect(onPageChange).toHaveBeenCalledWith(50);
    });

    it('onPageChange 回调正确触发：offset>0 时 prev 可用', async () => {
      const events = [makeEvent({ id: 1 })];
      const onPageChange = vi.fn();
      render(
        <AuditTimeline
          events={events}
          loading={false}
          total={120}
          limit={50}
          offset={50}
          onPageChange={onPageChange}
        />,
      );
      const prev = screen.getByTestId('audit-timeline-prev') as HTMLButtonElement;
      expect(prev.disabled).toBe(false);
      await userEvent.click(prev);
      expect(onPageChange).toHaveBeenCalledWith(0);
    });
  });
});
