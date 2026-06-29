import { CSSProperties } from 'react';

export interface SpinnerProps {
  /** Size in pixels; defaults to 24. */
  size?: number;
  /** Inline mode prevents display:block; useful inside buttons / table cells. */
  inline?: boolean;
  /** Accessible label; defaults to "加载中". */
  label?: string;
  /** Optional tone override for the ring color. */
  tone?: 'primary' | 'muted';
  /** Optional className passthrough. */
  className?: string;
  /** Optional style passthrough. */
  style?: CSSProperties;
}

const TONE_COLOR: Record<NonNullable<SpinnerProps['tone']>, string> = {
  primary: '#2563eb',
  muted: '#9ca3af',
};

/**
 * Lightweight CSS-driven spinner. No external animation library required.
 *
 * Visual: a 1/4 arc that rotates. The `role="status"` + `aria-label` make
 * screen readers announce the loading state.
 */
export function Spinner({
  size = 24,
  inline = false,
  label = '加载中',
  tone = 'primary',
  className,
  style,
}: SpinnerProps) {
  const containerStyle: CSSProperties = inline
    ? { display: 'inline-flex', verticalAlign: 'middle', lineHeight: 0 }
    : { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' };
  const ringStyle: CSSProperties = {
    width: size,
    height: size,
    border: `${Math.max(2, Math.round(size / 8))}px solid rgba(0,0,0,0.08)`,
    borderTopColor: TONE_COLOR[tone],
    borderRadius: '50%',
    animation: 'rxps-spin 0.8s linear infinite',
  };
  return (
    <span
      role="status"
      aria-label={label}
      className={className}
      style={{ ...containerStyle, ...style }}
      data-testid="rxps-spinner"
    >
      <span style={ringStyle} aria-hidden="true" />
    </span>
  );
}