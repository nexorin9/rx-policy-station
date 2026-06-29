/**
 * rx-policy-station · /adapters 适配器状态监控面板（任务 36）
 *
 * 三大区块：
 *   1. 状态面板 — UnpushedAlert 红色告警 + 在线 / 离线 / 降级 / 已停用 计数
 *   2. 适配器列表 — vendor / protocol / endpoint / 状态徽标 / 最近心跳 / 最近拉取版本 / 心跳测试
 *   3. 注册新适配器 — AdapterRegisterForm（vendor + protocol + endpoint + credentials_ref）
 *
 * 行为：
 *   - 进入页面：并行 GET /v1/adapters 与 GET /v1/adapters/status
 *   - 后端不可达：渲染 STUB_ADAPTERS / STUB_STATUS（与 RulesListPage 同模式的降级）
 *   - 注册成功 → 自动重新拉取列表与状态
 *   - 心跳测试成功 → 局部更新该行 + 自动重新拉取状态
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, EmptyState, Spinner, Table, TableColumn } from '../components';
import { AdapterRegisterForm } from '../components/AdapterRegisterForm';
import { HeartbeatButton } from '../components/HeartbeatButton';
import { UnpushedAlert } from '../components/UnpushedAlert';
import { useAuth } from '../auth/AuthProvider';
import {
  registerAdapter,
  safeGetAdapterStatus,
  safeListAdapters,
  STUB_ADAPTERS,
  STUB_STATUS,
} from '../api/adapters';
import type {
  Adapter,
  AdapterStatus,
  AdapterStatusSummary,
  RegisterAdapterInput,
} from '../types/adapter';
import { ADAPTER_PROTOCOL_LABEL, ADAPTER_STATUS_LABEL } from '../types/adapter';

const STATUS_TONE: Record<AdapterStatus, 'success' | 'warning' | 'danger' | 'muted'> = {
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
  disabled: 'muted',
};

const summaryRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  marginBottom: '0.75rem',
  fontSize: '0.8125rem',
  color: '#6b7280',
};

const metricsBoxStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
  gap: '0.5rem',
  marginBottom: '0.75rem',
};

const metricCardStyle: React.CSSProperties = {
  padding: '0.625rem 0.875rem',
  background: '#f9fafb',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
};

const metricLabelStyle: React.CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  marginBottom: 2,
};

const metricValueStyle: React.CSSProperties = {
  fontSize: '1.25rem',
  fontWeight: 700,
  color: '#111827',
};

const bannerStyle: React.CSSProperties = {
  padding: '0.5rem 0.875rem',
  borderRadius: 6,
  background: '#fef2f2',
  border: '1px solid #fecaca',
  color: '#991b1b',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
};

const stubNoticeStyle: React.CSSProperties = {
  padding: '0.5rem 0.875rem',
  borderRadius: 6,
  background: '#eef2ff',
  border: '1px solid #c7d2fe',
  color: '#3730a3',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
};

const registerWrapStyle: React.CSSProperties = {
  padding: '0.875rem',
  background: '#f9fafb',
  border: '1px dashed #d1d5db',
  borderRadius: 6,
  marginBottom: '0.75rem',
};

const registerTitleStyle: React.CSSProperties = {
  fontSize: '0.875rem',
  fontWeight: 600,
  marginBottom: '0.5rem',
  color: '#111827',
};

function formatRelativeTime(iso: string | null): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const delta = Date.now() - t;
  if (delta < 60_000) return `${Math.max(1, Math.floor(delta / 1000))} 秒前`;
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return `${Math.floor(delta / 86_400_000)} 天前`;
}

function summarizeError(err: string | undefined): string {
  if (!err) return '未知错误';
  if (err.includes('Failed to fetch') || err.includes('NetworkError')) return '网络不可达';
  if (err.startsWith('HTTP 404')) return '端点不存在（404）';
  if (err.startsWith('HTTP 5')) return '后端服务异常';
  return err;
}

export function AdaptersPage() {
  const { user } = useAuth();
  const [adapters, setAdapters] = useState<Adapter[]>([]);
  const [status, setStatus] = useState<AdapterStatusSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registerOkMsg, setRegisterOkMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [aRes, sRes] = await Promise.all([safeListAdapters(), safeGetAdapterStatus()]);
    if (aRes.degraded && sRes.degraded) {
      setDegraded(true);
      setAdapters(STUB_ADAPTERS);
      setStatus(STUB_STATUS);
      setError('后端不可达，当前展示 4 条样例适配器与 1 条样例状态用于验证面板交互。');
    } else {
      setDegraded(false);
      setAdapters(aRes.adapters);
      setStatus(sRes.status);
      const firstErr = aRes.error ?? sRes.error;
      if (firstErr) setError(summarizeError(firstErr));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const handleRegister = useCallback(
    async (input: RegisterAdapterInput) => {
      setRegistering(true);
      setRegisterError(null);
      setRegisterOkMsg(null);
      try {
        const created = await registerAdapter({
          ...input,
          actor: user?.employeeId ?? 'unknown',
        });
        setRegisterOkMsg(`已注册 ${created.vendor}（${created.id}）`);
        setShowRegister(false);
        await reload();
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        setRegisterError(msg);
      } finally {
        setRegistering(false);
      }
    },
    [user, reload],
  );

  const handleHeartbeatOk = useCallback(
    (_updated: Adapter) => {
      // 局部刷新即可；这里简单 reload 确保状态面板与未下发计数同步。
      reload();
    },
    [reload],
  );

  const displayAdapters = useMemo(() => {
    // 稳定的展示顺序：offline > degraded > online > disabled；同状态按 vendor 升序
    const rank: Record<AdapterStatus, number> = { offline: 0, degraded: 1, online: 2, disabled: 3 };
    return [...adapters].sort((a, b) => {
      const sa = a.derived_status ?? a.status;
      const sb = b.derived_status ?? b.status;
      const r = rank[sa] - rank[sb];
      if (r !== 0) return r;
      return a.vendor.localeCompare(b.vendor);
    });
  }, [adapters]);

  const columns: TableColumn<Adapter>[] = [
    {
      key: 'vendor',
      title: '厂商',
      width: 160,
      render: (row) => (
        <div>
          <div style={{ fontWeight: 500 }}>{row.vendor}</div>
          <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>{row.id}</div>
        </div>
      ),
    },
    {
      key: 'protocol',
      title: '协议',
      width: 160,
      render: (row) => ADAPTER_PROTOCOL_LABEL[row.protocol] ?? row.protocol,
    },
    {
      key: 'endpoint',
      title: '端点',
      render: (row) => (
        <code style={{ fontSize: '0.75rem', color: '#374151' }}>{row.endpoint}</code>
      ),
    },
    {
      key: 'status',
      title: '运行态',
      width: 96,
      render: (row) => {
        const s = row.derived_status ?? row.status;
        return <Badge tone={STATUS_TONE[s]}>{ADAPTER_STATUS_LABEL[s]}</Badge>;
      },
    },
    {
      key: 'last_heartbeat',
      title: '最近心跳',
      width: 140,
      render: (row) => (
        <span style={{ fontSize: '0.8125rem', color: '#4b5563' }}>
          {formatRelativeTime(row.last_heartbeat)}
        </span>
      ),
    },
    {
      key: 'last_pulled',
      title: '最近拉取版本',
      width: 200,
      render: (row) => (
        <code style={{ fontSize: '0.75rem', color: '#6b7280' }}>
          {row.last_pulled_version ?? '—'}
        </code>
      ),
    },
    {
      key: 'enabled',
      title: '启用',
      width: 72,
      align: 'center',
      render: (row) => (row.enabled ? <Badge tone="info">已启用</Badge> : <Badge tone="muted">停用</Badge>),
    },
    {
      key: 'actions',
      title: '操作',
      width: 200,
      align: 'right',
      render: (row) => (
        <HeartbeatButton
          adapterId={row.id}
          adapterVendor={row.vendor}
          onSuccess={handleHeartbeatOk}
        />
      ),
    },
  ];

  const totalActiveRulesHint = degraded
    ? STUB_STATUS.unpushed_rules + 12
    : undefined; // 后端在 status 端点不返回 total_active_rules，前端用 UI 文案不显式展示。

  return (
    <>
      <Card
        title="适配器状态面板"
        extra={
          <div style={{ display: 'inline-flex', gap: '0.5rem' }}>
            <Button
              variant="secondary"
              size="small"
              onClick={reload}
              disabled={loading}
              data-testid="adapters-reload"
            >
              {loading ? (
                <>
                  <Spinner size={12} inline tone="muted" label="加载中" />
                  加载中…
                </>
              ) : (
                '刷新'
              )}
            </Button>
            <Button
              size="small"
              onClick={() => {
                setShowRegister((s) => !s);
                setRegisterError(null);
              }}
              data-testid="adapters-toggle-register"
            >
              {showRegister ? '收起注册表单' : '注册新适配器'}
            </Button>
          </div>
        }
      >
        {error && (
          <div style={degraded ? stubNoticeStyle : bannerStyle} role={degraded ? 'status' : 'alert'} data-testid={degraded ? 'adapters-stub-notice' : 'adapters-error'}>
            {error}
          </div>
        )}

        {status && (
          <>
            <div style={metricsBoxStyle}>
              <Metric label="总适配器" value={status.total} />
              <Metric label="在线" value={status.online} tone="success" />
              <Metric label="降级" value={status.degraded} tone="warning" />
              <Metric label="离线" value={status.offline} tone="danger" />
              <Metric label="已停用" value={status.disabled} tone="muted" />
            </div>

            <UnpushedAlert
              unpushedRules={status.unpushed_rules}
              onlineCount={status.online}
              totalActiveRules={totalActiveRulesHint}
            />
          </>
        )}

        {registerOkMsg && (
          <div
            style={{
              padding: '0.5rem 0.875rem',
              borderRadius: 6,
              background: '#ecfdf5',
              border: '1px solid #a7f3d0',
              color: '#065f46',
              fontSize: '0.8125rem',
              marginBottom: '0.75rem',
            }}
            role="status"
            data-testid="adapter-register-ok"
          >
            {registerOkMsg}
          </div>
        )}

        {showRegister && (
          <div style={registerWrapStyle}>
            <div style={registerTitleStyle}>注册新适配器</div>
            <AdapterRegisterForm
              onSubmit={handleRegister}
              onCancel={() => {
                setShowRegister(false);
                setRegisterError(null);
              }}
              externalError={registerError}
              busy={registering}
            />
          </div>
        )}

        <div style={summaryRowStyle}>
          <span>
            {loading ? '加载中…' : degraded ? `展示 ${displayAdapters.length} 条样例适配器` : `共 ${displayAdapters.length} 个适配器`}
          </span>
          {status?.generated_at && (
            <span data-testid="adapters-status-generated-at">
              状态生成于 {new Date(status.generated_at).toLocaleTimeString('zh-CN')}
            </span>
          )}
        </div>

        {displayAdapters.length === 0 && !loading ? (
          <EmptyState
            title="尚未注册适配器"
            description="点击右上角「注册新适配器」接入 HIS / EMR / 医保前置审核等下游。"
            action={
              <Button size="small" onClick={() => setShowRegister(true)}>
                注册新适配器
              </Button>
            }
          />
        ) : (
          <Table
            columns={columns}
            data={displayAdapters}
            rowKey={(row) => row.id}
            empty={null}
            data-testid="adapters-table"
          />
        )}
      </Card>
    </>
  );
}

function Metric({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: number;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'muted';
}) {
  const colorMap: Record<string, string> = {
    success: '#065f46',
    warning: '#92400e',
    danger: '#991b1b',
    muted: '#6b7280',
    neutral: '#111827',
  };
  return (
    <div style={metricCardStyle}>
      <div style={metricLabelStyle}>{label}</div>
      <div style={{ ...metricValueStyle, color: colorMap[tone] }}>{value}</div>
    </div>
  );
}