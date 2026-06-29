/**
 * /audit · 审计回放页（任务 13 + 任务 37）
 *
 * 任务 13 模块：
 *  - 时间区间 + 规则选择 → 触发 verify-chain
 *  - 「下载 JSON-LD 自检包」→ export-bundle → 浏览器下载
 *  - 「下载 PDF 报告」→ export-pdf → 浏览器下载
 *  - 「校验已下载的 bundle」→ 黏贴 JSON → verify-bundle
 *
 * 任务 37 模块：
 *  - 时间区间 + 规则过滤 + audit_event 流（AuditTimeline，时间倒序 + 关联 payload）
 *  - TimePointReplay：任意历史时点 active 规则集回放
 *  - HitDetails：按 prescription_eval_id 反查拦截依据
 *  - 角色守卫：仅 audit 角色可访问（router.tsx RequireRole）
 *  - 降级：后端不可达时给出 stub + 降级提示
 */
import { useEffect, useState } from 'react';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Table } from '../components/Table';
import { EmptyState } from '../components/EmptyState';
import { AuditTimeline } from '../components/AuditTimeline';
import { TimePointReplay, isValidIsoTs } from '../components/TimePointReplay';
import { HitDetails } from '../components/HitDetails';
import {
  verifyChain,
  exportBundle,
  verifyBundle as verifyBundleApi,
  exportPdf,
  downloadJsonLd,
  downloadPdf,
  safeListEvents,
  canAccessAuditPage,
  type VerifyChainResult,
  type JsonLdBundle,
  type VerifyBundleResult,
  type ListEventsFilter,
} from '../api/audit';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const labelStyle: React.CSSProperties = {
  fontSize: '0.8125rem',
  color: '#6b7280',
  fontWeight: 500,
};

const inputStyle: React.CSSProperties = {
  padding: '0.4rem 0.6rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  fontFamily: 'inherit',
  background: '#fff',
  color: '#111827',
};

const actionRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  alignItems: 'center',
};

const noticeStyle: React.CSSProperties = {
  background: 'linear-gradient(90deg, #ede9fe, #dbeafe)',
  color: '#3730a3',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #c7d2fe',
};

const errorStyle: React.CSSProperties = {
  background: '#fef2f2',
  color: '#991b1b',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #fecaca',
};

const okStyle: React.CSSProperties = {
  background: '#ecfdf5',
  color: '#065f46',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #a7f3d0',
};

const guardStyle: React.CSSProperties = {
  padding: '2rem',
  textAlign: 'center',
  color: '#991b1b',
  background: '#fef2f2',
  border: '1px solid #fecaca',
  borderRadius: 8,
};

interface VerifyFilters {
  from_ts: string;
  to_ts: string;
  rule_id: string;
}

const EMPTY_VERIFY_FILTERS: VerifyFilters = { from_ts: '', to_ts: '', rule_id: '' };

/** 生成 stub bundle（后端不可达降级） */
function stubBundle(ruleIds: string[]): JsonLdBundle {
  const now = new Date().toISOString();
  return {
    '@context': { '@vocab': 'https://schema.org/' },
    '@type': 'MedicalGuideline',
    '@id': `urn:rxps:audit_bundle:stub:${Date.now()}`,
    generated_at: now,
    generator: 'rx-policy-station/0.1.0 (degraded stub)',
    bundle_manifest_sha256: '0'.repeat(64),
    bundle_signature: 'degraded',
    range: { from_ts: null, to_ts: null, rule_ids: ruleIds, range_total: 0, total_in_db: 0 },
    '@graph': [],
  };
}

export function AuditPage() {
  // 任务 37：角色守卫（与 router.tsx RequireRole 双保险）
  const { user } = useAuth();
  if (user && !canAccessAuditPage(user.role)) {
    return (
      <div style={guardStyle} data-testid="audit-role-guard">
        <h2 style={{ margin: '0 0 8px' }}>403 · 权限不足</h2>
        <p style={{ margin: 0, fontSize: '0.875rem' }}>
          审计回放页仅 <code>audit</code> 角色可访问；当前角色为 <code>{user.role}</code>。
        </p>
      </div>
    );
  }

  // 任务 13 状态
  const [filters, setFilters] = useState<VerifyFilters>(EMPTY_VERIFY_FILTERS);
  const [verifyResult, setVerifyResult] = useState<VerifyChainResult | null>(null);
  const [bundle, setBundle] = useState<JsonLdBundle | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bundleVerifyText, setBundleVerifyText] = useState('');
  const [bundleVerifyResult, setBundleVerifyResult] = useState<VerifyBundleResult | null>(null);

  // 任务 37 状态：事件流过滤
  const [eventFilter, setEventFilter] = useState<ListEventsFilter>({
    from_ts: '',
    to_ts: '',
    rule_id: '',
    action: '',
  });
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsDegraded, setEventsDegraded] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsOffset, setEventsOffset] = useState(0);
  const [events, setEvents] = useState<import('../api/audit').AuditEvent[]>([]);

  // 任务 37 联动：从 AuditTimeline 选中事件时，自动填入 prescription_eval_id
  const [prefillEvalId, setPrefillEvalId] = useState<string>('');

  useEffect(() => {
    // 首次加载：自动跑一次 verify（用空 filter = 整链）
    void doVerify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doVerify() {
    setVerifying(true);
    setError(null);
    try {
      const result = await verifyChain({
        from_ts: filters.from_ts || undefined,
        to_ts: filters.to_ts || undefined,
        rule_id: filters.rule_id || undefined,
      });
      setVerifyResult(result);
      setDegraded(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.status === 0 || err.status >= 500) {
          setDegraded(true);
        }
      } else {
        setError(String(err));
      }
    } finally {
      setVerifying(false);
    }
  }

  async function doExportBundle() {
    setExportingBundle(true);
    setError(null);
    try {
      const ruleIds = filters.rule_id ? [filters.rule_id] : [];
      const b = await exportBundle({
        from_ts: filters.from_ts || undefined,
        to_ts: filters.to_ts || undefined,
        rule_ids: ruleIds.length > 0 ? ruleIds : undefined,
      });
      setBundle(b);
      setDegraded(false);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        setDegraded(true);
        const ruleIds = filters.rule_id ? [filters.rule_id] : [];
        const stub = stubBundle(ruleIds);
        setBundle(stub);
        setError('后端不可达，已生成降级 stub bundle。');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setExportingBundle(false);
    }
  }

  function doDownloadBundle() {
    if (!bundle) return;
    downloadJsonLd(bundle, `rxps-audit-bundle-${Date.now()}.json`);
  }

  async function doExportPdf() {
    setExportingPdf(true);
    setError(null);
    try {
      const blob = await exportPdf({
        rule_id: filters.rule_id || undefined,
        from_ts: filters.from_ts || undefined,
        to_ts: filters.to_ts || undefined,
      });
      downloadPdf(blob, `rxps-audit-report-${Date.now()}.pdf`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingPdf(false);
    }
  }

  async function doVerifyBundleText() {
    setError(null);
    if (!bundleVerifyText.trim()) {
      setError('请粘贴 JSON-LD bundle 内容');
      return;
    }
    try {
      const parsed = JSON.parse(bundleVerifyText);
      const result = await verifyBundleApi(parsed);
      setBundleVerifyResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBundleVerifyResult(null);
    }
  }

  // 任务 37：事件流查询
  async function doQueryEvents() {
    setEventsError(null);
    if (eventFilter.from_ts && !isValidIsoTs(eventFilter.from_ts)) {
      setEventsError('起始时间非法，请输入合法 ISO 时间戳');
      return;
    }
    if (eventFilter.to_ts && !isValidIsoTs(eventFilter.to_ts)) {
      setEventsError('结束时间非法，请输入合法 ISO 时间戳');
      return;
    }
    setEventsLoading(true);
    try {
      const { result, degraded: dgr } = await safeListEvents({
        ...eventFilter,
        from_ts: eventFilter.from_ts || undefined,
        to_ts: eventFilter.to_ts || undefined,
        rule_id: eventFilter.rule_id || undefined,
        action: eventFilter.action || undefined,
        limit: 50,
        offset: eventsOffset,
      });
      setEvents(result.items);
      setEventsTotal(result.total);
      setEventsDegraded(dgr);
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : String(err));
    } finally {
      setEventsLoading(false);
    }
  }

  function onEventsPageChange(nextOffset: number) {
    setEventsOffset(nextOffset);
    setTimeout(() => void doQueryEvents(), 0);
  }

  const actionEntries = verifyResult
    ? Object.entries(verifyResult.action_counts).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* ============= 任务 13：链校验 / bundle 导出 / PDF ============= */}
      <Card title="审计回放 / 自检包导出">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div style={fieldStyle}>
            <label style={labelStyle}>起始时间（ISO，可选）</label>
            <input
              type="text"
              placeholder="2026-06-01T00:00:00Z"
              value={filters.from_ts}
              onChange={(e) => setFilters({ ...filters, from_ts: e.target.value })}
              style={inputStyle}
            />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>结束时间（ISO，可选）</label>
            <input
              type="text"
              placeholder="2026-06-30T23:59:59Z"
              value={filters.to_ts}
              onChange={(e) => setFilters({ ...filters, to_ts: e.target.value })}
              style={inputStyle}
            />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>规则 ID（UUID，可选）</label>
            <input
              type="text"
              placeholder="如需限定到单条规则"
              value={filters.rule_id}
              onChange={(e) => setFilters({ ...filters, rule_id: e.target.value })}
              style={inputStyle}
            />
          </div>
        </div>

        <div style={{ marginTop: 16, ...actionRowStyle }}>
          <Button onClick={doVerify} disabled={verifying} variant="secondary">
            {verifying ? '校验中…' : '1) 校验整链'}
          </Button>
          <Button onClick={doExportBundle} disabled={exportingBundle} variant="primary">
            {exportingBundle ? '导出中…' : '2) 导出 JSON-LD 自检包'}
          </Button>
          <Button onClick={doDownloadBundle} disabled={!bundle} variant="secondary">
            下载 bundle
          </Button>
          <Button onClick={doExportPdf} disabled={exportingPdf} variant="secondary">
            {exportingPdf ? '生成中…' : '下载 PDF 报告'}
          </Button>
        </div>

        {degraded && (
          <div style={{ marginTop: 12, ...noticeStyle }}>
            后端 /v1/audit/* 暂不可达（demo 模式）。当 backend 启动后此提示自动消失；以下展示降级数据。
          </div>
        )}
        {error && (
          <div style={{ marginTop: 12, ...errorStyle }}>错误：{error}</div>
        )}
      </Card>

      {/* 校验结果 */}
      <Card title="链校验结果">
        {verifyResult ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={verifyResult.ok ? okStyle : errorStyle}>
              {verifyResult.ok ? '✓ 链自洽' : `✗ 链不一致：${verifyResult.reason ?? 'unknown'}`}
            </div>
            <div style={{ fontSize: '0.875rem', color: '#374151' }}>
              范围内事件数：<b>{verifyResult.range_total}</b> · DB 总事件数：<b>{verifyResult.total}</b>
              {verifyResult.first_event_id !== undefined && (
                <> · 范围首条 id：<b>{verifyResult.first_event_id}</b></>
              )}
              {verifyResult.last_event_id !== undefined && (
                <> · 范围末条 id：<b>{verifyResult.last_event_id}</b></>
              )}
            </div>

            {actionEntries.length > 0 && (
              <>
                <h4 style={{ fontSize: '0.9rem', color: '#374151', margin: '8px 0 4px' }}>动作分布</h4>
                <Table
                  columns={[
                    { key: 'action', title: 'Action', width: 240, render: (row) => row.action },
                    { key: 'count', title: 'Count', width: 100, render: (row) => <Badge tone="info">{String(row.count)}</Badge> },
                  ]}
                  data={actionEntries.map(([action, count]) => ({ action, count }))}
                  rowKey={(row) => row.action}
                />
              </>
            )}
          </div>
        ) : (
          <EmptyState title="尚未校验" description="点击「1) 校验整链」按钮触发" />
        )}
      </Card>

      {/* Bundle 状态 */}
      <Card
        title="当前 bundle"
        extra={bundle ? `manifest sha256: ${bundle.bundle_manifest_sha256.slice(0, 16)}…` : null}
      >
        {bundle ? (
          <pre
            style={{
              background: '#0b1020',
              color: '#e5e7eb',
              padding: 12,
              borderRadius: 6,
              fontSize: '0.75rem',
              maxHeight: 320,
              overflow: 'auto',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          >
            {JSON.stringify(bundle, null, 2)}
          </pre>
        ) : (
          <EmptyState title="尚未导出" description="点击「2) 导出 JSON-LD 自检包」" />
        )}
      </Card>

      {/* 校验已下载的 bundle */}
      <Card title="校验外部 JSON-LD bundle">
        <p style={{ fontSize: '0.8125rem', color: '#6b7280', margin: '0 0 8px' }}>
          粘贴一份 bundle 的 JSON 内容，可用于飞检 / 医保对账自检。
        </p>
        <textarea
          value={bundleVerifyText}
          onChange={(e) => setBundleVerifyText(e.target.value)}
          placeholder='{"@context":...,"@graph":[...]}'
          style={{ ...inputStyle, minHeight: 120, fontFamily: 'ui-monospace, monospace', width: '100%' }}
        />
        <div style={{ ...actionRowStyle, marginTop: 8 }}>
          <Button onClick={doVerifyBundleText} variant="primary">
            校验 bundle
          </Button>
          {bundleVerifyResult && (
            <div style={bundleVerifyResult.ok ? okStyle : errorStyle}>
              {bundleVerifyResult.ok
                ? '✓ bundle 自洽'
                : '✗ 错误：' + bundleVerifyResult.errors.join(' / ')}
            </div>
          )}
        </div>
      </Card>

      {/* ============= 任务 37：事件流 + 时点回放 + 拦截依据 ============= */}

      {/* 事件流 */}
      <Card
        title="审计事件流（任务 37）"
        extra={
          eventsTotal > 0 ? (
            <span style={{ fontSize: '0.8125rem', color: '#6b7280' }}>共 {eventsTotal} 条</span>
          ) : null
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div style={fieldStyle}>
            <label style={labelStyle}>起始时间（ISO）</label>
            <input
              data-testid="events-from-ts"
              type="text"
              placeholder="2026-06-01T00:00:00Z"
              value={eventFilter.from_ts ?? ''}
              onChange={(e) => setEventFilter({ ...eventFilter, from_ts: e.target.value })}
              style={inputStyle}
            />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>结束时间（ISO）</label>
            <input
              data-testid="events-to-ts"
              type="text"
              placeholder="2026-06-30T23:59:59Z"
              value={eventFilter.to_ts ?? ''}
              onChange={(e) => setEventFilter({ ...eventFilter, to_ts: e.target.value })}
              style={inputStyle}
            />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>规则 ID</label>
            <input
              data-testid="events-rule-id"
              type="text"
              placeholder="如 R0001"
              value={eventFilter.rule_id ?? ''}
              onChange={(e) => setEventFilter({ ...eventFilter, rule_id: e.target.value })}
              style={inputStyle}
            />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>动作（action）</label>
            <input
              data-testid="events-action"
              type="text"
              placeholder="如 prescription.eval"
              value={eventFilter.action ?? ''}
              onChange={(e) => setEventFilter({ ...eventFilter, action: e.target.value })}
              style={inputStyle}
            />
          </div>
        </div>

        <div style={{ ...actionRowStyle, marginTop: 12 }}>
          <Button onClick={() => { setEventsOffset(0); void doQueryEvents(); }} disabled={eventsLoading} variant="primary" data-testid="events-query-btn">
            {eventsLoading ? '查询中…' : '查询事件流'}
          </Button>
          {eventsDegraded && (
            <span style={noticeStyle}>后端 /v1/audit/events 暂不可达（demo 模式）</span>
          )}
          {eventsError && (
            <span style={errorStyle}>错误：{eventsError}</span>
          )}
        </div>

        <div style={{ marginTop: 16 }}>
          <AuditTimeline
            events={events}
            loading={eventsLoading}
            total={eventsTotal}
            limit={50}
            offset={eventsOffset}
            onPageChange={onEventsPageChange}
            onEventClick={(ev) => {
              if (ev.prescription_eval_id) {
                setPrefillEvalId(ev.prescription_eval_id);
              }
            }}
            emptyTitle="尚无事件"
            emptyDescription="设置时间区间 / 规则 / 动作后点击「查询事件流」"
          />
        </div>
      </Card>

      {/* 时点回放 */}
      <Card title="任意时点 active 规则集回放（任务 37）">
        <p style={{ fontSize: '0.8125rem', color: '#6b7280', margin: '0 0 8px' }}>
          输入一个历史时点（ISO），还原当时 active 的规则集。可用于飞检 / 内部追溯「某次拦截当时生效了哪些规则」。
        </p>
        <TimePointReplay />
      </Card>

      {/* 拦截依据 */}
      <Card title="拦截依据查询（按 prescription_eval_id）（任务 37）">
        <p style={{ fontSize: '0.8125rem', color: '#6b7280', margin: '0 0 8px' }}>
          输入评估 ID（由 mock-adapter / 评估端生成），反查当时命中的全部规则 + 上下文。可通过上方事件流点击自动填入。
        </p>
        <HitDetails defaultPrescriptionEvalId={prefillEvalId} />
      </Card>
    </div>
  );
}
