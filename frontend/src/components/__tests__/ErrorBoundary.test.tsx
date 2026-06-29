import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../ErrorBoundary';
import { Button } from '../Button';

function Boom(): JSX.Element {
  throw new Error('boom-from-test');
}

function Ok(): JSX.Element {
  return <div data-testid="ok-child">child rendered</div>;
}

describe('<ErrorBoundary />', () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  beforeAll(() => {
    // MatchMedia stub is already in src/__tests__/setup.ts; nothing extra here.
  });

  afterAll(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('renders children when no error', () => {
    render(
      <ErrorBoundary>
        <Ok />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('ok-child')).toBeInTheDocument();
  });

  it('renders fallback Card with scope label when child throws', () => {
    render(
      <ErrorBoundary scope="test-scope">
        <Boom />
      </ErrorBoundary>,
    );
    // The fallback renders the Card title which includes the scope.
    expect(screen.getByText(/配置台发生未捕获错误 · test-scope/)).toBeInTheDocument();
    // And it exposes both 重试 and 返回规则列表 buttons.
    expect(screen.getByText('重试')).toBeInTheDocument();
    expect(screen.getByText('返回规则列表')).toBeInTheDocument();
  });

  it('calls onError callback when child throws', () => {
    const onError = vi.fn();
    render(
      <ErrorBoundary onError={onError}>
        <Boom />
      </ErrorBoundary>,
    );
    // React 18 dev StrictMode may double-invoke. Accept >=1.
    expect(onError.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(onError.mock.calls[0][0].message).toBe('boom-from-test');
  });

  it('supports custom fallback render', () => {
    const fallback = vi.fn(() => <div data-testid="custom-fallback">custom</div>);
    render(
      <ErrorBoundary fallback={fallback}>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('custom-fallback')).toBeInTheDocument();
    // Accept >=1 because of StrictMode double-invocation.
    expect(fallback.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('exposes 重试 button that resets the boundary', () => {
    let throwNow = true;
    function Maybe(): JSX.Element {
      if (throwNow) throw new Error('reset-target');
      return <Ok />;
    }
    const { rerender } = render(
      <ErrorBoundary>
        <Maybe />
      </ErrorBoundary>,
    );
    // First state: fallback visible. Click 重试 to reset error state.
    expect(screen.getByText('重试')).toBeInTheDocument();
    screen.getByText('重试').click();
    throwNow = false;
    rerender(
      <ErrorBoundary>
        <Maybe />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId('ok-child')).toBeInTheDocument();
  });

  it('exposes 重试 and 返回规则列表 buttons', () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText('重试')).toBeInTheDocument();
    expect(screen.getByText('返回规则列表')).toBeInTheDocument();
  });

  it('Button import is non-empty (defensive reference)', () => {
    expect(typeof Button).toBe('function');
  });
});