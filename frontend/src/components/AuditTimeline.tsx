/**
 * AuditTimeline · 审计事件流（任务 37）
 *
 * 按 ts 倒序展示 audit_event，每条显示：
 *   - ts (ISO)
 *   - actor (工号)
 *   - action (枚举，含人类可读 label)
 *   - rule_id / version_hash 短哈希
 *   - prescription_eval_id（如有）
 *   - payload_sha256 短哈希（点击展开查看完整 payload）
 *
 * 输入：
 *   - events: AuditEvent[]（已倒序）
 *   - loading: 是否正在加载
 *   - total: 总数（用于分页）
 *   - onPageChange: (offset: number) => void
 */
import { CSSProperties, useState } from 'react';
import { Badge } from './Badge';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { Spinner } from './Spinner';
import type { AuditAction, AuditEvent } from '../api/audit';

const wrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const itemStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '180px 120px 1fr auto',
  gap: 8,
  padding: '0.625rem 0.75rem',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
  background: '#fafafa',
  fontSize: '0.8125rem',
  alignItems: 'center',
};

const headerStyle: CSSProperties = {
  ...itemStyle,
  background: '#f3f4f6',
  fontWeight: 600,
  color: '#374151',
};

const tsCell: CSSProperties = { color: '#1f2937', fontFamily: 'ui-monospace, monospace', fontSize: '0.75rem' };
const actorCell: CSSProperties = { color: '#374151' };
const actionCell: CSSProperties = { color: '#111827', fontWeight: 500 };
const detailCell: CSSProperties = { color: '#4b5563', fontSize: '0.75rem' };

const payloadStyle: CSSProperties = {
  marginTop: 6,
  background: '#0b1020',
  color: '#e5e7eb',
  padding: 8,
  borderRadius: 4,
  fontSize: '0.7rem',
  maxHeight: 180,
  overflow: 'auto',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

/** AuditAction → 人类可读 label + Badge tone */
const ACTION_LABEL: Record<string, { label: string; tone: 'info' | 'success' | 'warning' | 'danger' | 'neutral' | 'muted' }> = {
  'rule.version.created': { label: '规则版本创建', tone: 'info' },
  'rule.version.retired': { label: '规则版本下线', tone: 'muted' },
  'signoff.ticket.created': { label: '签核工单创建', tone: 'info' },
  'signoff.approved': { label: '签核通过', tone: 'success' },
  'signoff.rejected': { label: '签核驳回', tone: 'warning' },
  'signoff.forced_retired': { label: '强制下线', tone: 'danger' },
  'state.transition': { label: '状态转换', tone: 'info' },
  'adapter.pushed': { label: '规则下发', tone: 'success' },
  'adapter.heartbeat_lost': { label: '适配器心跳丢失', tone: 'warning' },
  'prescription.eval': { label: '处方评估', tone: 'warning' },
  'verify.chain': { label: '链校验', tone: 'info' },
  'export.bundle': { label: '导出审计包', tone: 'neutral' },
};

function actionBadge(action: AuditAction): { label: string; tone: 'info' | 'success' | 'warning' | 'danger' | 'neutral' | 'muted' } {
  if (ACTION_LABEL[action]) return ACTION_LABEL[action];
  return { label: action, tone: 'neutral' };
}

function shortHash(h: string | null | undefined, len = 12): string {
  if (!h) return '—';
  if (h.length <= len + 2) return h;
  return `${h.slice(0, len)}…`;
}

export interface AuditTimelineProps {
  events: AuditEvent[];
  loading?: boolean;
  total?: number;
  limit?: number;
  offset?: number;
  onPageChange?: (offset: number) => void;
  /** 点击事件回调（用于在父页面触发时点回放 / 拦截依据联动） */
  onEventClick?: (event: AuditEvent) => void;
  emptyTitle?: string;
  emptyDescription?: string;
}

export function AuditTimeline({
  events,
  loading = false,
  total = 0,
  limit = 50,
  offset = 0,
  onPageChange,
  onEventClick,
  emptyTitle = '尚无事件',
  emptyDescription = '请选择时间区间 / 规则过滤并点击「查询」',
}: AuditTimelineProps) {
  const [expandedId, setExpandedId] = useState<number | null>(null);

  if (loading) {
    return (
      <div style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
        <Spinner size={16} inline /> 加载事件流…
      </div>
    );
  }

  if (events.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + events.length, total);
  const canPrev = offset > 0;
  const canNext = offset + events.length < total;

  return (
    <div style={wrapperStyle}>
      <div style={headerStyle}>
        <div>ts（ISO）</div>
        <div>actor</div>
        <div>action / rule / version</div>
        <div style={{ textAlign: 'right' }}>关联</div>
      </div>
      {events.map((ev) => {
        const ab = actionBadge(ev.action);
        const isExpanded = expandedId === ev.id;
        return (
          <div
            key={ev.id}
            style={itemStyle}
            data-testid={`audit-event-${ev.id}`}
            role={onEventClick ? 'button' : undefined}
            onClick={() => {
              if (onEventClick) onEventClick(ev);
              setExpandedId(isExpanded ? null : ev.id);
            }}
            onKeyDown={(e) => {
              if (onEventClick && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onEventClick(ev);
                setExpandedId(isExpanded ? null : ev.id);
              }
            }}
            tabIndex={onEventClick ? 0 : -1}
          >
            <div style={tsCell}>{ev.ts}</div>
            <div style={actorCell}>{ev.actor}</div>
            <div style={actionCell}>
              <Badge tone={ab.tone}>{ab.label}</Badge>{' '}
              {ev.rule_id && (
                <span style={{ marginLeft: 6, color: '#374151' }}>rule={ev.rule_id}</span>
              )}{' '}
              {ev.version_hash && (
                <span style={{ marginLeft: 6, color: '#6b7280' }}>v={shortHash(ev.version_hash)}</span>
              )}
              {isExpanded && ev.payload && (
                <pre style={payloadStyle} data-testid={`audit-event-payload-${ev.id}`}>
                  {JSON.stringify(ev.payload, null, 2)}
                </pre>
              )}
            </div>
            <div style={{ ...detailCell, textAlign: 'right' }}>
              {ev.prescription_eval_id ? (
                <Badge tone="danger">拦截 {shortHash(ev.prescription_eval_id, 10)}</Badge>
              ) : (
                <span style={{ color: '#9ca3af' }}>—</span>
              )}
            </div>
          </div>
        );
      })}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: '0.8125rem',
          color: '#6b7280',
          marginTop: 8,
        }}
      >
        <span>
          第 {pageStart}–{pageEnd} 条 / 共 {total} 条
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            variant="secondary"
            size="small"
            disabled={!canPrev}
            onClick={() => onPageChange?.(Math.max(0, offset - limit))}
            data-testid="audit-timeline-prev"
          >
            上一页
          </Button>
          <Button
            variant="secondary"
            size="small"
            disabled={!canNext}
            onClick={() => onPageChange?.(offset + limit)}
            data-testid="audit-timeline-next"
          >
            下一页
          </Button>
        </div>
      </div>
    </div>
  );
}
