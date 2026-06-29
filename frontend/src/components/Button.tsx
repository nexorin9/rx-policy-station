import { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'small' | 'medium';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  children: ReactNode;
  type?: 'button' | 'submit' | 'reset';
}

const variantStyles: Record<ButtonVariant, CSSProperties> = {
  primary: { background: '#2563eb', color: '#ffffff', border: '1px solid #2563eb' },
  secondary: { background: '#ffffff', color: '#374151', border: '1px solid #d1d5db' },
  ghost: { background: 'transparent', color: '#374151', border: '1px solid transparent' },
  danger: { background: '#dc2626', color: '#ffffff', border: '1px solid #dc2626' },
};

const sizeStyles: Record<ButtonSize, CSSProperties> = {
  small: { padding: '0.25rem 0.625rem', fontSize: '0.8125rem' },
  medium: { padding: '0.5rem 1rem', fontSize: '0.875rem' },
};

export function Button({
  variant = 'primary',
  size = 'medium',
  block = false,
  disabled = false,
  children,
  style,
  ...rest
}: ButtonProps) {
  const merged: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.375rem',
    borderRadius: 6,
    fontWeight: 500,
    lineHeight: 1.4,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.6 : 1,
    transition: 'background 0.15s, border-color 0.15s',
    width: block ? '100%' : undefined,
    ...variantStyles[variant],
    ...sizeStyles[size],
    ...style,
  };

  return (
    <button type="button" style={merged} disabled={disabled} {...rest}>
      {children}
    </button>
  );
}
