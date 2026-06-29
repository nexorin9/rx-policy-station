import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Spinner } from '../Spinner';

describe('<Spinner />', () => {
  it('renders with role=status and aria-label', () => {
    render(<Spinner />);
    const node = screen.getByRole('status');
    expect(node).toBeInTheDocument();
    expect(node).toHaveAttribute('aria-label', '加载中');
  });

  it('supports custom label', () => {
    render(<Spinner label="正在拉取规则列表" />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-label', '正在拉取规则列表');
  });

  it('renders the inline mode container', () => {
    render(<Spinner inline size={16} />);
    const node = screen.getByTestId('rxps-spinner');
    expect(node).toBeInTheDocument();
  });

  it('uses data-testid for tests', () => {
    render(<Spinner />);
    expect(screen.getByTestId('rxps-spinner')).toBeInTheDocument();
  });
});