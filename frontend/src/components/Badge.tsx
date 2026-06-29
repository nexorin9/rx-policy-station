import { CSSProperties, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'muted';

const toneStyles: Record<BadgeTone, CSSProperties> = {
  neutral: { background: '#f3f4f6', color: '#374151' },
  info: { background: '#dbeafe', color: '#1e40af' },
  success: { background: '#d1fae5', color: '#065f46' },
  warning: { background: '#fef3c7', color: '#92400e' },
  danger: { background: '#fee2e2', color: '#991b1b' },
  muted: { background: '#f9fafb', color: '#9ca3af' },
};

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  style?: CSSProperties;
}

export function Badge({ tone = 'neutral', children, style }: BadgeProps) {
  const merged: CSSProperties = {
    display: 'inline-block',
    padding: '0.125rem 0.5rem',
    borderRadius: 999,
    fontSize: '0.75rem',
    fontWeight: 600,
    lineHeight: 1.5,
    letterSpacing: 0.2,
    ...toneStyles[tone],
    ...style,
  };
  return <span style={merged}>{children}</span>;
}

/**
 * Map a rule_state enum to a Badge tone for consistent colour semantics.
 */
export function stateTone(state: string): BadgeTone {
  switch (state) {
    case 'active':
      return 'success';
    case 'testing':
      return 'info';
    case 'draft':
      return 'warning';
    case 'retired':
      return 'muted';
    default:
      return 'neutral';
  }
}

/**
 * Map a rule_severity enum to a Badge tone.
 */
export function severityTone(severity: string): BadgeTone {
  switch (severity) {
    case 'block':
      return 'danger';
    case 'warn':
      return 'warning';
    case 'pass':
      return 'success';
    case 'info':
      return 'info';
    default:
      return 'neutral';
  }
}
