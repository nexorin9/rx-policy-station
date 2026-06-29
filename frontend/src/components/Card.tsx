import { CSSProperties, ReactNode } from 'react';

export interface CardProps {
  title?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  bordered?: boolean;
  padding?: number | string;
  style?: CSSProperties;
  className?: string;
}

const baseStyle: CSSProperties = {
  background: '#ffffff',
  borderRadius: 8,
  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
  overflow: 'hidden',
};

const borderedStyle: CSSProperties = {
  border: '1px solid #e5e7eb',
};

const titleRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '0.875rem 1.25rem',
  borderBottom: '1px solid #e5e7eb',
  fontWeight: 600,
  fontSize: '1rem',
  color: '#111827',
};

export function Card({
  title,
  extra,
  children,
  bordered = true,
  padding = '1.25rem',
  style,
  className,
}: CardProps) {
  const merged: CSSProperties = {
    ...baseStyle,
    ...(bordered ? borderedStyle : {}),
    ...style,
  };

  return (
    <div className={`rxps-card ${className ?? ''}`.trim()} style={merged}>
      {(title || extra) && (
        <div style={titleRowStyle}>
          <div>{title}</div>
          {extra && <div style={{ fontSize: '0.875rem' }}>{extra}</div>}
        </div>
      )}
      <div style={{ padding }}>{children}</div>
    </div>
  );
}
