/**
 * rx-policy-station · UnpushedAlert（任务 36）
 *
 * 红色 banner — 当前 active 规则集中存在未下发到任一在线 adapter 的规则。
 * 触发条件：status.unpushed_rules > 0。
 * 视觉：与 RulesListPage 的"加载失败"banner 同语义的告警色，但更醒目（红/橙 + icon）。
 */

import { CSSProperties, ReactNode } from 'react';
import { Badge } from './Badge';

const wrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '0.625rem',
  padding: '0.625rem 0.875rem',
  borderRadius: 6,
  background: '#fef2f2',
  border: '1px solid #fecaca',
  color: '#991b1b',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
  lineHeight: 1.45,
};

const iconStyle: CSSProperties = {
  fontSize: '1rem',
  fontWeight: 700,
  flex: '0 0 auto',
  width: 22,
  height: 22,
  borderRadius: '50%',
  background: '#dc2626',
  color: '#ffffff',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const titleStyle: CSSProperties = {
  fontWeight: 600,
  fontSize: '0.875rem',
  marginBottom: 2,
};

const detailStyle: CSSProperties = {
  color: '#7f1d1d',
};

export interface UnpushedAlertProps {
  /** 未下发规则数；0 时不渲染 banner。 */
  unpushedRules: number;
  /** 当前在线 adapter 数（用于上下文文案）。 */
  onlineCount?: number;
  /** 总 active 规则数（用于上下文文案）。 */
  totalActiveRules?: number;
  /** 可选自定义详情文本。 */
  children?: ReactNode;
  'data-testid'?: string;
}

export function UnpushedAlert({
  unpushedRules,
  onlineCount,
  totalActiveRules,
  children,
  'data-testid': testId,
}: UnpushedAlertProps) {
  if (!Number.isFinite(unpushedRules) || unpushedRules <= 0) return null;

  const ctx =
    onlineCount !== undefined && totalActiveRules !== undefined
      ? `当前在线适配器 ${onlineCount} 个，active 规则 ${totalActiveRules} 条`
      : onlineCount !== undefined
        ? `当前在线适配器 ${onlineCount} 个`
        : '';

  return (
    <div role="alert" style={wrapStyle} data-testid={testId ?? 'unpushed-alert'}>
      <span style={iconStyle} aria-hidden="true">
        !
      </span>
      <div style={{ flex: 1 }}>
        <div style={titleStyle}>
          <span style={{ marginRight: 6 }}>未下发规则告警</span>
          <Badge tone="danger">{unpushedRules}</Badge>
        </div>
        <div style={detailStyle}>
          当前 active 规则集中存在 <strong>{unpushedRules}</strong> 条规则未成功推送到任一在线适配器。
          {ctx ? `（${ctx}）` : ''}
          {' '}请检查离线适配器并手动触发心跳，或在 5 分钟内等待下一轮 hot-reload。
        </div>
        {children}
      </div>
    </div>
  );
}