/**
 * TimePointReplay · 任意历史时点 active 规则集回放（任务 37）
 *
 * 输入：ISO 时间戳（如 "2026-06-01T00:00:00Z"）。
 * 输出：当时 active 的规则列表（rule_id / rule_name / severity / version_hash / 生效区间）。
 *
 * 行为：
 *  - 用户输入时间戳 + 点击「回放」→ 调 safeReplayAt
 *  - 后端不可达 → 显示降级提示 + 1 条 stub snapshot
 *  - 渲染规则列表（Table）+ 状态徽标
 *  - 与 AuditPage 联动：onSnapshot 可被父组件缓存 / 联动 diff
 */
import { CSSProperties, useState } from 'react';
import { Button } from './Button';
import { Badge, severityTone } from './Badge';
import { Spinner } from './Spinner';
import { EmptyState } from './EmptyState';
import { Table } from './Table';
import { ApiError } from '../api/client';
import { safeReplayAt, type ReplayRule, type ReplaySnapshot } from '../api/audit';

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const labelStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: '#6b7280',
  fontWeight: 500,
};

const inputStyle: CSSProperties = {
  padding: '0.4rem 0.6rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  background: '#fff',
  color: '#111827',
};

const actionRowStyle: CSSProperties = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  flexWrap: 'wrap',
  marginTop: 8,
};

const noticeStyle: React.CSSProperties = {
  background: 'linear-gradient(90deg, #ede9fe, #dbeafe)',
  color: '#3730a3',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #c7d2fe',
  marginTop: 12,
};

const errorStyle: React.CSSProperties = {
  background: '#fef2f2',
  color: '#991b1b',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #fecaca',
  marginTop: 12,
};

const okStyle: React.CSSProperties = {
  background: '#ecfdf5',
  color: '#065f46',
  padding: '0.5rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.8125rem',
  border: '1px solid #a7f3d0',
  marginTop: 12,
};

/** 简易 ISO 时间戳合法性校验 */
export function isValidIsoTs(ts: string): boolean {
  if (!ts) return false;
  const d = new Date(ts);
  return !Number.isNaN(d.getTime());
}

export interface TimePointReplayProps {
  /** 默认填充的时间戳（可选） */
  defaultTs?: string;
  /** 快照回调：父组件可缓存以联动其他视图 */
  onSnapshot?: (snapshot: ReplaySnapshot) => void;
}

export function TimePointReplay({ defaultTs = '', onSnapshot }: TimePointReplayProps) {
  const [ts, setTs] = useState<string>(defaultTs);
  const [snapshot, setSnapshot] = useState<ReplaySnapshot | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doReplayWithTs(targetTs: string) {
    setError(null);
    if (!isValidIsoTs(targetTs)) {
      setError('请输入合法的 ISO 时间戳（如 2026-06-01T00:00:00Z）');
      return;
    }
    setLoading(true);
    try {
      const { result, degraded: dgr } = await safeReplayAt(targetTs);
      setSnapshot(result);
      setDegraded(dgr);
      onSnapshot?.(result);
    } catch (err) {
      // safe 包装后理论上不再抛出；保留保险
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(String(err));
      }
    } finally {
      setLoading(false);
    }
  }

  async function doReplay() {
    return doReplayWithTs(ts);
  }

  function doReplayNow() {
    // 用一个明确的时间戳避免依赖 state 同步
    const now = new Date().toISOString();
    setTs(now);
    void doReplayWithTs(now);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="time-point-replay">
      <div style={{ ...fieldStyle }}>
        <label style={labelStyle} htmlFor="replay-ts">
          任意历史时点（ISO 时间戳）
        </label>
        <input
          id="replay-ts"
          data-testid="replay-ts-input"
          type="text"
          placeholder="2026-06-01T00:00:00Z"
          value={ts}
          onChange={(e) => setTs(e.target.value)}
          style={inputStyle}
        />
      </div>

      <div style={actionRowStyle}>
        <Button onClick={doReplay} disabled={loading} variant="primary" data-testid="replay-btn">
          {loading ? '回放中…' : '回放'}
        </Button>
        <Button onClick={doReplayNow} disabled={loading} variant="secondary" data-testid="replay-now-btn">
          回到「现在」
        </Button>
      </div>

      {error && <div style={errorStyle} data-testid="replay-error">错误：{error}</div>}

      {snapshot && !error && (
        <>
          {degraded && (
            <div style={noticeStyle} data-testid="replay-degraded">
              后端 /v1/audit/replay 暂不可达（demo 模式），以下为降级 stub。回放链路本身仍可在后端启动后即时恢复。
            </div>
          )}
          <div style={okStyle} data-testid="replay-summary">
            ✓ {snapshot.ts} 当时 active 规则共 <b>{snapshot.total_active}</b> 条
          </div>

          {snapshot.rules.length === 0 ? (
            <EmptyState
              title="该时点无 active 规则"
              description="可能尚未上线任何规则，或所选时间早于系统首次部署"
            />
          ) : (
            <Table
              data-testid="replay-rules-table"
              columns={[
                {
                  key: 'rule_id',
                  title: 'rule_id',
                  width: 110,
                  render: (row: ReplayRule) => <code>{row.rule_id}</code>,
                },
                {
                  key: 'rule_name',
                  title: 'rule_name',
                  render: (row: ReplayRule) => row.rule_name,
                },
                {
                  key: 'category',
                  title: 'category',
                  width: 150,
                  render: (row: ReplayRule) => <Badge tone="info">{row.category}</Badge>,
                },
                {
                  key: 'severity',
                  title: 'severity',
                  width: 100,
                  render: (row: ReplayRule) => (
                    <Badge tone={severityTone(row.severity)}>{row.severity}</Badge>
                  ),
                },
                {
                  key: 'version_hash',
                  title: 'version',
                  width: 220,
                  render: (row: ReplayRule) => (
                    <code style={{ fontSize: '0.7rem' }}>
                      {row.version_hash.length > 24 ? row.version_hash.slice(0, 24) + '…' : row.version_hash}
                    </code>
                  ),
                },
                {
                  key: 'effective_to',
                  title: 'effective_to',
                  width: 140,
                  render: (row: ReplayRule) =>
                    row.effective_to ? (
                      <code style={{ fontSize: '0.7rem' }}>{row.effective_to}</code>
                    ) : (
                      <Badge tone="success">无限期</Badge>
                    ),
                },
              ]}
              data={snapshot.rules}
              rowKey={(row) => row.rule_id}
            />
          )}
        </>
      )}

      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#6b7280' }}>
          <Spinner size={16} inline /> 正在回放…
        </div>
      )}
    </div>
  );
}
