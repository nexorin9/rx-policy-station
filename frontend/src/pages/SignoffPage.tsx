import { CSSProperties, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { Badge, stateTone } from '../components/Badge';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Spinner } from '../components/Spinner';
import { Table, TableColumn } from '../components/Table';
import { PreflightHints } from '../components/PreflightHints';
import { SignoffActions } from '../components/SignoffActions';
import type { SignConfirmAction } from '../components/SignConfirmDialog';
import { SignoffTicket, SignoffActionResult, safeListTickets, fetchPreflightForTicket, SIGNOFF_STATE_LABEL } from '../api/signoff';
import { useAuth } from '../auth/AuthProvider';
import type { PreflightHints as PreflightHintsData } from '../components/PreflightHints';
import {
  RULE_CATEGORY_LABEL,
  RULE_SEVERITY_LABEL,
} from '../types/rule';
import { ApiError } from '../api/client';

/**
 * SignoffPage — 待签工单列表 + AI 预审展示（task 23 联动）。
 *
 * Layout (3 columns at >=1100px, 1 column otherwise):
 *   - Left: 待签工单列表（按 created_at 倒序），每行带状态/严重度/AI 预审徽标
 *   - Center (when ticket selected): 选中工单的详细预审提示（conflicts / gaps / suggestions）
 *   - Right: 选中工单的"签核操作"按钮组（approve / reject / forceRetire）
 *
 * 角色：
 *   - signoff / info  → 可以人签/驳回
 *   - info            → 强制下线
 *   - audit           → 只读
 *   - clinician       → 不可访问本路由（路由守卫已拦截）
 */

const wrapStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '1rem',
};

const listCardExtraStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.5rem',
};

const ticketRowSelected: CSSProperties = {
  background: '#eff6ff',
  fontWeight: 600,
};

const detailRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
  gap: '1rem',
  alignItems: 'start',
};

const ticketDetailStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  padding: '0.75rem',
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  borderRadius: 6,
  fontSize: '0.8125rem',
  color: '#1f2937',
};

const ticketDetailLabel: CSSProperties = {
  fontSize: '0.6875rem',
  color: '#6b7280',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  fontWeight: 600,
};

const actionColStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  padding: '0.75rem',
  background: '#ffffff',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
};

const degradedStyle: CSSProperties = {
  background: '#faf5ff',
  border: '1px solid #e9d5ff',
  color: '#6b21a8',
  padding: '0.5rem 0.625rem',
  borderRadius: 6,
  fontSize: '0.75rem',
  marginBottom: '0.5rem',
};

const errorBannerStyle: CSSProperties = {
  background: '#fef2f2',
  border: '1px solid #fecaca',
  color: '#991b1b',
  padding: '0.5rem 0.625rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  marginBottom: '0.5rem',
};

const historyLinkStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: '#2563eb',
  textDecoration: 'none',
};

const messageStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: '#374151',
  lineHeight: 1.5,
  margin: 0,
};

const columnLabelStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  fontWeight: 600,
  marginBottom: '0.25rem',
};

function categoryLabel(category: string): string {
  if (category in RULE_CATEGORY_LABEL) {
    return RULE_CATEGORY_LABEL[category as keyof typeof RULE_CATEGORY_LABEL];
  }
  return category;
}

function severityLabel(severity: string): string {
  if (severity in RULE_SEVERITY_LABEL) {
    return RULE_SEVERITY_LABEL[severity as keyof typeof RULE_SEVERITY_LABEL];
  }
  return severity;
}

function formatTs(ts: string | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return ts;
  }
}

function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return hash.length <= 12 ? hash : `${hash.slice(0, 12)}…`;
}

export function SignoffPage() {
  const { user } = useAuth();
  const [tickets, setTickets] = useState<SignoffTicket[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preflightByTicket, setPreflightByTicket] = useState<Record<string, PreflightHintsData | null>>({});
  const [preflightDegradedByTicket, setPreflightDegradedByTicket] = useState<Record<string, boolean>>({});
  const [preflightLoading, setPreflightLoading] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await safeListTickets({ state: 'pending', limit: 50 });
      setTickets(resp.items);
      setDegraded(resp.degraded);
      if (resp.items.length > 0 && !selectedId) {
        setSelectedId(resp.items[0].id);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(`${err.status} ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : '加载工单失败');
      }
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 选中 ticket → 加载预审
  useEffect(() => {
    if (!selectedId) return;
    const t = tickets.find((x) => x.id === selectedId);
    if (!t) return;
    if (preflightByTicket[selectedId] !== undefined) return;
    let cancelled = false;
    setPreflightLoading((m) => ({ ...m, [selectedId]: true }));
    void fetchPreflightForTicket(t).then((r) => {
      if (cancelled) return;
      setPreflightByTicket((m) => ({ ...m, [selectedId]: r.hints }));
      setPreflightDegradedByTicket((m) => ({ ...m, [selectedId]: r.degraded }));
      setPreflightLoading((m) => ({ ...m, [selectedId]: false }));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, tickets]);

  const selected = selectedId ? tickets.find((t) => t.id === selectedId) ?? null : null;

  const handleActionDone = (payload: { action: SignConfirmAction; result: SignoffActionResult }) => {
    if (payload.result.new_state === 'approved') {
      // approve 之后从待签列表移除
      setTickets((cur) => cur.filter((t) => t.id !== selectedId));
      if (selectedId) {
        const remaining = tickets.filter((t) => t.id !== selectedId);
        setSelectedId(remaining.length > 0 ? remaining[0].id : null);
      }
    } else {
      // reject / forceRetire 也将工单从 pending 列表移除（历史可在 /signoff/history 看）
      setTickets((cur) => cur.filter((t) => t.id !== selectedId));
      if (selectedId) {
        const remaining = tickets.filter((t) => t.id !== selectedId);
        setSelectedId(remaining.length > 0 ? remaining[0].id : null);
      }
    }
  };

  const columns: TableColumn<SignoffTicket>[] = [
    {
      key: 'created',
      title: '提交时间',
      width: 180,
      render: (t) => (
        <span style={{ fontSize: '0.8125rem', color: '#374151' }}>{formatTs(t.created_at)}</span>
      ),
    },
    {
      key: 'rule',
      title: '规则',
      render: (t) => (
        <div>
          <div style={{ fontWeight: 600, color: '#111827' }}>{t.rule_name}</div>
          <div style={{ fontSize: '0.75rem', color: '#6b7280' }}>
            {t.rule_id} · {categoryLabel(t.rule_category)}
          </div>
        </div>
      ),
    },
    {
      key: 'severity',
      title: '严重度',
      width: 90,
      align: 'center',
      render: (t) => <Badge tone={stateToneForSeverity(t.rule_severity)}>{severityLabel(t.rule_severity)}</Badge>,
    },
    {
      key: 'state',
      title: '状态',
      width: 90,
      align: 'center',
      render: (t) => <Badge tone={stateTone(t.state)}>{SIGNOFF_STATE_LABEL[t.state]}</Badge>,
    },
    {
      key: 'requester',
      title: '提交人',
      width: 130,
      render: (t) => <span style={{ fontSize: '0.8125rem' }}>{t.requester}</span>,
    },
    {
      key: 'version',
      title: '版本哈希',
      width: 140,
      render: (t) => (
        <code style={{ fontSize: '0.75rem', color: '#374151' }}>{t.short_version_hash}</code>
      ),
    },
  ];

  const headerExtra = (
    <span style={listCardExtraStyle}>
      <Link to="/signoff/history" style={historyLinkStyle} data-testid="signoff-history-link">
        签核历史 →
      </Link>
    </span>
  );

  return (
    <div style={wrapStyle} data-testid="signoff-page">
      <Card
        title="待签工单"
        extra={headerExtra}
        padding="0.75rem"
      >
        {degraded && (
          <div style={degradedStyle} data-testid="signoff-degraded-banner">
            后端未连接 — 当前展示的是样例数据；所有签核动作仅作本地演示。
          </div>
        )}
        {error && (
          <div style={errorBannerStyle} role="alert" data-testid="signoff-error-banner">
            {error}
          </div>
        )}
        {loading ? (
          <div style={{ padding: '2rem', textAlign: 'center' }}>
            <Spinner label="正在加载待签工单…" />
          </div>
        ) : tickets.length === 0 ? (
          <EmptyState
            icon="✓"
            title="暂无待签工单"
            description={
              degraded
                ? '（当前为样例数据，配置台未连接后端 — 请先启动 docker-compose。）'
                : '所有 pending 状态的签核工单已处理完毕。'
            }
            data-testid="signoff-empty"
          />
        ) : (
          <div>
            <Table
              columns={columns}
              data={tickets}
              rowKey={(t) => t.id}
              onRowClick={(t) => setSelectedId(t.id)}
              size="small"
              empty="— 暂无工单 —"
              {...({ 'data-testid': 'signoff-table' } as object)}
            />
            {selected && (
              <div style={{ ...detailRowStyle, marginTop: '0.875rem' }} data-testid="signoff-detail">
                <div style={ticketDetailStyle} data-testid="signoff-detail-card">
                  <div>
                    <div style={ticketDetailLabel}>规则 · 变更摘要</div>
                    <p style={messageStyle}>
                      <strong>{selected.rule_name}</strong>（{selected.rule_id}）
                    </p>
                    <p style={messageStyle}>{selected.message ?? '— 未提供变更消息 —'}</p>
                  </div>
                  <div>
                    <div style={ticketDetailLabel}>作者 / 提交人</div>
                    <div>
                      <span style={{ fontSize: '0.8125rem' }}>
                        作者 {selected.author ?? '—'} · 提交人 {selected.requester}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div style={ticketDetailLabel}>版本哈希</div>
                    <code style={{ fontSize: '0.75rem' }}>{shortHash(selected.version_hash)}</code>
                  </div>
                  <div>
                    <div style={ticketDetailLabel}>创建时间</div>
                    <span style={{ fontSize: '0.8125rem' }}>{formatTs(selected.created_at)}</span>
                  </div>
                </div>

                <div style={actionColStyle}>
                  <div style={columnLabelStyle}>AI 预审 · Preflight（仅辅助）</div>
                  {preflightLoading[selected.id] ? (
                    <Spinner label="正在加载预审…" />
                  ) : (
                    <PreflightHints
                      hints={preflightByTicket[selected.id] ?? null}
                      degraded={
                        preflightDegradedByTicket[selected.id] === true ||
                        (preflightByTicket[selected.id] === undefined && false) ||
                        preflightByTicket[selected.id] === null
                      }
                    />
                  )}
                  <div style={columnLabelStyle}>签核动作</div>
                  <SignoffActions
                    ticket={selected}
                    onDone={handleActionDone}
                    {...(user?.role === 'audit' ? { readOnly: true } : {})}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            size="small"
            variant="secondary"
            onClick={() => void load()}
            data-testid="signoff-refresh"
            disabled={loading}
          >
            刷新
          </Button>
        </div>
      </Card>
    </div>
  );
}

function stateToneForSeverity(severity: string): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  switch (severity) {
    case 'block':
      return 'danger';
    case 'warn':
      return 'warning';
    case 'info':
      return 'info';
    case 'pass':
      return 'success';
    default:
      return 'neutral';
  }
}
