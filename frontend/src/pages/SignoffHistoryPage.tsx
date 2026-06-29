import { CSSProperties, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Card';
import { Badge, stateTone } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { Spinner } from '../components/Spinner';
import { Table, TableColumn } from '../components/Table';
import { Button } from '../components/Button';
import {
  SignoffTicket,
  SignoffTicketState,
  SIGNOFF_TICKET_STATES,
  SIGNOFF_STATE_LABEL,
  safeListTickets,
} from '../api/signoff';
import { ApiError } from '../api/client';
import { RULE_CATEGORY_LABEL, RULE_SEVERITY_LABEL } from '../types/rule';

/**
 * SignoffHistoryPage — 签核历史列表（已闭环工单）。
 *
 * 与 /signoff 的差异：
 *   - 默认 state=approved，但可通过下拉切换 approved / rejected / forced_retired
 *   - 每行展示签核人 / 签核时间 / 原因（reason 字段）
 *   - 此页**不**提供 approve / reject / forceRetire 按钮（已闭环）
 *
 * 角色（路由守卫 /signoff/history 限定 signoff / info / audit 三种）：
 *   - audit     → 必读
 *   - signoff   → 复核自己的工作
 *   - info      → 复核强制下线
 */

const HISTORY_FILTERS: SignoffTicketState[] = [
  'approved',
  'rejected',
  'forced_retired',
];

const filterRowStyle: CSSProperties = {
  display: 'inline-flex',
  gap: '0.375rem',
  alignItems: 'center',
  flexWrap: 'wrap',
};

const filterChipStyle = (active: boolean): CSSProperties => ({
  padding: '0.25rem 0.625rem',
  border: active ? '2px solid #2563eb' : '1px solid #d1d5db',
  background: active ? '#dbeafe' : '#ffffff',
  color: '#111827',
  borderRadius: 6,
  fontSize: '0.8125rem',
  cursor: 'pointer',
  fontWeight: 500,
});

const backLinkStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: '#2563eb',
  textDecoration: 'none',
  marginRight: '0.625rem',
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

const reasonBoxStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#374151',
  background: '#f9fafb',
  border: '1px solid #f3f4f6',
  borderRadius: 4,
  padding: '0.25rem 0.5rem',
  maxWidth: 280,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
};

function formatTs(ts: string | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return ts;
  }
}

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

export function SignoffHistoryPage() {
  const [filter, setFilter] = useState<SignoffTicketState>('approved');
  const [tickets, setTickets] = useState<SignoffTicket[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);

  const load = useCallback(async (state: SignoffTicketState) => {
    setLoading(true);
    setError(null);
    try {
      const resp = await safeListTickets({ state, limit: 100 });
      setTickets(resp.items);
      setDegraded(resp.degraded);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(`${err.status} ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : '加载签核历史失败');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const columns: TableColumn<SignoffTicket>[] = [
    {
      key: 'signed_at',
      title: '签核时间',
      width: 180,
      render: (t) => (
        <span style={{ fontSize: '0.8125rem', color: '#374151' }}>{formatTs(t.signed_at)}</span>
      ),
    },
    {
      key: 'state',
      title: '结果',
      width: 110,
      align: 'center',
      render: (t) => <Badge tone={stateTone(t.state)}>{SIGNOFF_STATE_LABEL[t.state]}</Badge>,
    },
    {
      key: 'rule',
      title: '规则',
      render: (t) => (
        <div>
          <div style={{ fontWeight: 600, color: '#111827' }}>{t.rule_name}</div>
          <div style={{ fontSize: '0.75rem', color: '#6b7280' }}>
            {t.rule_id} · {categoryLabel(t.rule_category)} ·{' '}
            严重度 {severityLabel(t.rule_severity)}
          </div>
        </div>
      ),
    },
    {
      key: 'signer',
      title: '签核人',
      width: 160,
      render: (t) => (
        <div>
          <div style={{ fontSize: '0.8125rem' }}>{t.signer ?? '—'}</div>
          <div style={{ fontSize: '0.6875rem', color: '#9ca3af' }}>
            提交人 {t.requester}
          </div>
        </div>
      ),
    },
    {
      key: 'reason',
      title: '原因 / 意见',
      render: (t) => (
        <div style={reasonBoxStyle} data-testid={`signoff-history-reason-${t.id}`}>
          {t.reason ?? '—'}
        </div>
      ),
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

  return (
    <div data-testid="signoff-history-page">
    <Card
      title="签核历史"
      extra={
        <span style={{ fontSize: '0.8125rem' }}>
          <Link to="/signoff" style={backLinkStyle} data-testid="signoff-history-back">
            ← 返回待签
          </Link>
        </span>
      }
    >
      <div style={{ marginBottom: '0.75rem' }} data-testid="signoff-history-filters">
        <span style={{ fontSize: '0.8125rem', color: '#6b7280', marginRight: '0.5rem' }}>
          状态：
        </span>
        <div style={filterRowStyle}>
          {HISTORY_FILTERS.map((s) => (
            <div
              key={s}
              role="button"
              tabIndex={0}
              onClick={() => setFilter(s)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setFilter(s);
                }
              }}
              style={filterChipStyle(filter === s)}
              data-testid={`signoff-history-filter-${s}`}
            >
              {SIGNOFF_STATE_LABEL[s]}
            </div>
          ))}
        </div>
      </div>

      {degraded && (
        <div style={degradedStyle} data-testid="signoff-history-degraded-banner">
          后端未连接 — 当前展示的是样例历史数据。
        </div>
      )}
      {error && (
        <div style={errorBannerStyle} role="alert" data-testid="signoff-history-error-banner">
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '2rem', textAlign: 'center' }}>
          <Spinner label="正在加载签核历史…" />
        </div>
      ) : tickets.length === 0 ? (
        <EmptyState
          icon="○"
          title={`暂无 ${SIGNOFF_STATE_LABEL[filter]} 工单`}
          description={
            degraded
              ? '（当前为样例数据，配置台未连接后端 — 请先启动 docker-compose。）'
              : `该分类下尚无 ${SIGNOFF_STATE_LABEL[filter]} 记录。`
          }
          data-testid="signoff-history-empty"
        />
      ) : (
        <Table
          columns={columns}
          data={tickets}
          rowKey={(t) => t.id}
          size="small"
          empty="— 无数据 —"
          {...({ 'data-testid': 'signoff-history-table' } as object)}
        />
      )}

      <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          size="small"
          variant="secondary"
          onClick={() => void load(filter)}
          data-testid="signoff-history-refresh"
          disabled={loading}
        >
          刷新
        </Button>
      </div>
    </Card>
    </div>
  );
}

// 重新导出过滤列表供测试
export { HISTORY_FILTERS };
// SIGNOFF_TICKET_STATES 用于断言完整性
export const __test_hooks = { SIGNOFF_TICKET_STATES };
