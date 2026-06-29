import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../AuthProvider';
import { LoginPage } from '../LoginPage';

const ls = (): Storage | null => {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as { localStorage?: Storage };
    return g.localStorage ?? null;
  }
  return null;
};

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/rules" element={<div data-testid="rules-page">rules</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('<LoginPage />', () => {
  beforeEach(() => {
    try {
      ls()?.clear();
    } catch {
      /* ignore */
    }
  });

  it('renders 工号 / 姓名 / 4 个角色 chip / 进入按钮', async () => {
    renderLogin();
    expect(screen.getByLabelText('工号')).toBeInTheDocument();
    expect(screen.getByLabelText(/姓名/)).toBeInTheDocument();
    for (const r of ['clinician', 'signoff', 'info', 'audit'] as const) {
      expect(screen.getByTestId(`role-chip-${r}`)).toBeInTheDocument();
    }
    expect(screen.getByText('进入配置台')).toBeInTheDocument();
  });

  it('成功登录后跳到 /rules 并把 user 写入 localStorage', async () => {
    const user = userEvent.setup();
    renderLogin();

    const empInput = screen.getByLabelText('工号') as HTMLInputElement;
    await user.clear(empInput);
    await user.type(empInput, 'pharm-009');

    // Switch role to signoff
    await user.click(screen.getByTestId('role-chip-signoff'));

    await user.click(screen.getByText('进入配置台'));

    // Wait for the navigation to occur.
    expect(await screen.findByTestId('rules-page')).toBeInTheDocument();

    // Verify localStorage was written — wait for it to settle.
    await waitFor(() => {
      const stored = ls()?.getItem('rxps.auth.user');
      expect(stored).not.toBeNull();
      expect(stored).not.toBe('undefined');
      const parsed = JSON.parse(stored!);
      expect(parsed.employeeId).toBe('pharm-009');
      expect(parsed.role).toBe('signoff');
    });
  });

  it('工号字段设置了 required 属性', () => {
    renderLogin();
    const empInput = screen.getByLabelText('工号') as HTMLInputElement;
    expect(empInput).toBeRequired();
  });

  it('默认角色 = clinician (表单初始值)', () => {
    renderLogin();
    const clinicianChip = screen.getByTestId('role-chip-clinician') as HTMLElement;
    expect(clinicianChip.style.background).not.toBe('rgb(255, 255, 255)');
  });
});

vi.spyOn(console, 'warn').mockImplementation(() => undefined);