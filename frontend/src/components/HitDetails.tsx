/**
 * HitDetails · 拦截依据查询（任务 37）
 *
 * 输入：prescription_eval_id（适配器端 / 评估端生成的唯一评估 ID）。
 * 输出：当时命中的全部规则（rule_id / rule_name / severity / version_hash / hit_at / reason）。
 *
 * 使用场景：
 *  - 临床药师在收到「拦截」时，配置台 /audit 页面可输入 eval_id 反查依据
 *  - 医保对账 / 飞检时，外部凭 eval_id 索引拦截依据
 *
 * 行为：
 *  - 校验输入非空 → 调 safeHitDetails
 *  - 后端不可达 → 降级 stub
 *  - 渲染：上下文卡（patient/drug/dose/department/verdict）+ 命中规则列表
 */
import { CSSProperties, useEffect, useState } from 'react';
import { Button } from './Button';
import { Badge, severityTone } from './Badge';
import { Spinner } from './Spinner';
import { EmptyState } from './EmptyState';
import { Table } from './Table';
import { ApiError } from '../api/client';
import { safeHitDetails, type HitDetails as HitDetailsType, type HitRule } from '../api/audit';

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

const ctxBoxStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: 8,
  background: '#f9fafb',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
  padding: 12,
  fontSize: '0.8125rem',
  color: '#374151',
};

const ctxItemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
};

const ctxLabelStyle: CSSProperties = {
  fontSize: '0.7rem',
  color: '#6b7280',
  textTransform: 'uppercase',
  letterSpacing: 0.4,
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

export interface HitDetailsProps {
  /** 初始 prescription_eval_id（可选，父页面可联动 AuditTimeline 点击） */
  defaultPrescriptionEvalId?: string;
  /** 命中详情回调 */
  onDetails?: (details: HitDetailsType) => void;
}

export function HitDetails({ defaultPrescriptionEvalId = '', onDetails }: HitDetailsProps) {
  const [evalId, setEvalId] = useState<string>(defaultPrescriptionEvalId);
  const [details, setDetails] = useState<HitDetailsType | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * 与父组件（AuditPage）的 `defaultPrescriptionEvalId` 联动：
   * 当 AuditTimeline 点击 prescription.eval 事件时，父组件更新该 prop，
   * 这里同步到本地 state，触发 re-render。
   * （任务 37 联动要求）
   */
  useEffect(() => {
    if (defaultPrescriptionEvalId && defaultPrescriptionEvalId !== evalId) {
      setEvalId(defaultPrescriptionEvalId);
      // 同步清空旧详情，避免与新 eval_id 错位
      setDetails(null);
      setError(null);
    }
    // 仅在 prop 变化时同步；本地输入变更不应被覆盖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultPrescriptionEvalId]);

  async function doQuery() {
    setError(null);
    const trimmed = evalId.trim();
    if (!trimmed) {
      setError('请输入 prescription_eval_id');
      return;
    }
    setLoading(true);
    try {
      const { result, degraded: dgr } = await safeHitDetails(trimmed);
      setDetails(result);
      setDegraded(dgr);
      onDetails?.(result);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(String(err));
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="hit-details">
      <div style={fieldStyle}>
        <label style={labelStyle} htmlFor="hit-eval-id">
          prescription_eval_id（评估唯一 ID）
        </label>
        <input
          id="hit-eval-id"
          data-testid="hit-eval-id-input"
          type="text"
          placeholder="如 PE-2026-06-20-000123"
          value={evalId}
          onChange={(e) => setEvalId(e.target.value)}
          style={inputStyle}
        />
      </div>

      <div style={actionRowStyle}>
        <Button onClick={doQuery} disabled={loading} variant="primary" data-testid="hit-query-btn">
          {loading ? '查询中…' : '查询拦截依据'}
        </Button>
      </div>

      {error && (
        <div style={errorStyle} data-testid="hit-error">
          错误：{error}
        </div>
      )}

      {details && !error && (
        <>
          {degraded && (
            <div style={noticeStyle} data-testid="hit-degraded">
              后端 /v1/audit/hit-details 暂不可达（demo 模式），以下为降级 stub。真实评估记录可在后端启动后即时恢复。
            </div>
          )}

          <div style={ctxBoxStyle} data-testid="hit-context">
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>prescription_eval_id</span>
              <code>{details.prescription_eval_id}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>eval_at</span>
              <code>{details.eval_at}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>patient_hash</span>
              <code>{details.patient_hash}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>drug_code</span>
              <code>{details.drug_code}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>dose</span>
              <code>{details.dose}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>department_code</span>
              <code>{details.department_code}</code>
            </div>
            <div style={ctxItemStyle}>
              <span style={ctxLabelStyle}>verdict</span>
              <Badge tone={severityTone(details.verdict)}>{details.verdict}</Badge>
            </div>
          </div>

          {details.hits.length === 0 ? (
            <EmptyState
              title="该评估未命中任何规则"
              description="可能当时无 active 规则，或已过规则有效区间"
            />
          ) : (
            <Table
              data-testid="hit-rules-table"
              columns={[
                {
                  key: 'rule_id',
                  title: 'rule_id',
                  width: 110,
                  render: (row: HitRule) => <code>{row.rule_id}</code>,
                },
                {
                  key: 'rule_name',
                  title: 'rule_name',
                  render: (row: HitRule) => row.rule_name,
                },
                {
                  key: 'severity',
                  title: 'severity',
                  width: 90,
                  render: (row: HitRule) => (
                    <Badge tone={severityTone(row.severity)}>{row.severity}</Badge>
                  ),
                },
                {
                  key: 'version_hash',
                  title: 'version',
                  width: 220,
                  render: (row: HitRule) => (
                    <code style={{ fontSize: '0.7rem' }}>
                      {row.version_hash.length > 24 ? row.version_hash.slice(0, 24) + '…' : row.version_hash}
                    </code>
                  ),
                },
                {
                  key: 'hit_at',
                  title: 'hit_at',
                  width: 180,
                  render: (row: HitRule) => (
                    <code style={{ fontSize: '0.7rem' }}>{row.hit_at}</code>
                  ),
                },
                {
                  key: 'reason',
                  title: 'reason',
                  render: (row: HitRule) => (
                    <span style={{ fontSize: '0.75rem', color: '#374151' }}>{row.reason}</span>
                  ),
                },
              ]}
              data={details.hits}
              rowKey={(row, idx) => `${row.rule_id}-${idx}`}
            />
          )}
        </>
      )}

      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#6b7280' }}>
          <Spinner size={16} inline /> 正在查询…
        </div>
      )}
    </div>
  );
}
