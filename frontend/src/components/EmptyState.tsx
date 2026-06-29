import { CSSProperties, ReactNode } from 'react';

export interface EmptyStateProps {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  style?: CSSProperties;
  'data-testid'?: string;
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '3rem 1.5rem',
  textAlign: 'center',
  color: '#6b7280',
};

const iconStyle: CSSProperties = {
  width: 48,
  height: 48,
  borderRadius: 12,
  background: '#f3f4f6',
  color: '#9ca3af',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: '1.5rem',
  marginBottom: '1rem',
};

const titleStyle: CSSProperties = {
  fontSize: '1rem',
  fontWeight: 600,
  color: '#374151',
  marginBottom: '0.375rem',
};

const descStyle: CSSProperties = {
  fontSize: '0.875rem',
  color: '#9ca3af',
  maxWidth: 480,
  margin: '0 auto 1rem',
  lineHeight: 1.5,
};

export function EmptyState({ title, description, action, icon, style, 'data-testid': testId }: EmptyStateProps) {
  return (
    <div style={{ ...containerStyle, ...style }} data-testid={testId}>
      {icon && <div style={iconStyle}>{icon}</div>}
      {title && <div style={titleStyle}>{title}</div>}
      {description && <div style={descStyle}>{description}</div>}
      {action}
    </div>
  );
}
