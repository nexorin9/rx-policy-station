import { Component, ErrorInfo, ReactNode } from 'react';
import { Card } from './Card';
import { Button } from './Button';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Optional fallback render override. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** Optional label for the section — useful when multiple boundaries exist. */
  scope?: string;
  /** Called after a captured error is committed. */
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * React error boundary — surfaces render-time exceptions so the SPA does
 * not crash to a blank screen. The error is logged to console.error for
 * developer triage; a friendly fallback offers a "重试" action that
 * resets the boundary state.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary]', this.props.scope ?? '(unscoped)', error, info);
    this.props.onError?.(error, info);
  }

  reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);

    const scope = this.props.scope ? ` · ${this.props.scope}` : '';
    return (
      <Card title={`配置台发生未捕获错误${scope}`} style={{ maxWidth: 640, margin: '2rem auto' }}>
        <p style={{ color: '#b91c1c', fontWeight: 600, marginTop: 0 }}>
          {error.name}: {error.message}
        </p>
        {error.stack ? (
          <pre
            style={{
              maxHeight: 240,
              overflow: 'auto',
              background: '#f3f4f6',
              padding: '0.75rem',
              borderRadius: 6,
              fontSize: '0.75rem',
              color: '#1f2937',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {error.stack}
          </pre>
        ) : null}
        <div style={{ marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
          <Button onClick={this.reset}>重试</Button>
          <Button variant="secondary" onClick={() => window.location.assign('/rules')}>
            返回规则列表
          </Button>
        </div>
      </Card>
    );
  }
}