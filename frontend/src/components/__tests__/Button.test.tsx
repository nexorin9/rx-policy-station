import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../Button';

describe('Button', () => {
  it('renders children and forwards click', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>保存</Button>);
    const btn = screen.getByRole('button', { name: '保存' });
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('respects disabled', async () => {
    const onClick = vi.fn();
    render(
      <Button onClick={onClick} disabled>
        不可点
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: '不可点' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders block style when block prop set', () => {
    render(<Button block>全宽</Button>);
    const btn = screen.getByRole('button', { name: '全宽' });
    expect(btn.style.width).toBe('100%');
  });
});
