// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth, ALL_ROLES, ROLE_LABELS } from '../AuthProvider';

function Probe() {
  const { user, login, logout, canAccess } = useAuth();
  return (
    <div>
      <div data-testid="user">{user ? `${user.role}:${user.employeeId}` : 'guest'}</div>
      <button
        type="button"
        onClick={() =>
          login({ employeeId: 'pharm-001', displayName: '王临床', role: 'signoff' })
        }
      >
        login
      </button>
      <button type="button" onClick={() => logout()}>
        logout
      </button>
      <div data-testid="can-signoff">{canAccess(['signoff']) ? 'yes' : 'no'}</div>
      <div data-testid="can-info">{canAccess(['info']) ? 'yes' : 'no'}</div>
      <div data-testid="can-public">{canAccess('public') ? 'yes' : 'no'}</div>
    </div>
  );
}

describe('AuthProvider', () => {
  beforeEach(() => {
    // jsdom localStorage: guard for environments where it is not pre-installed.
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) ls.clear();
  });

  it('starts unauthenticated and exposes canAccess helpers', async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('guest');
    });
    expect(screen.getByTestId('can-signoff')).toHaveTextContent('no');
    expect(screen.getByTestId('can-public')).toHaveTextContent('yes');
  });

  it('persists login and updates role checks', async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('guest');
    });
    await userEvent.click(screen.getByRole('button', { name: 'login' }));
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('signoff:pharm-001');
    });
    expect(screen.getByTestId('can-signoff')).toHaveTextContent('yes');
    expect(screen.getByTestId('can-info')).toHaveTextContent('no');
  });

  it('logout clears user state', async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('guest');
    });
    await userEvent.click(screen.getByRole('button', { name: 'login' }));
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('signoff:pharm-001');
    });
    await userEvent.click(screen.getByRole('button', { name: 'logout' }));
    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('guest');
    });
  });

  it('exposes all four role labels in Chinese', () => {
    expect(ALL_ROLES.length).toBe(4);
    expect(ROLE_LABELS.clinician).toBe('临床药师');
    expect(ROLE_LABELS.signoff).toBe('主任药师 / 签核');
    expect(ROLE_LABELS.info).toBe('信息科');
    expect(ROLE_LABELS.audit).toBe('审计 / 飞检');
  });
});
