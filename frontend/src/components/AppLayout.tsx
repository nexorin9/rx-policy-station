import { ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { ROLE_LABELS, useAuth } from '../auth/AuthProvider';
import { Button } from './Button';
import { ErrorToast } from './ErrorToast';

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  height: 56,
  padding: '0 1.5rem',
  background: '#0f172a',
  color: '#f8fafc',
  borderBottom: '1px solid #1e293b',
  position: 'sticky',
  top: 0,
  zIndex: 50,
};

const brandStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.5rem',
  fontWeight: 700,
  fontSize: '1rem',
  color: '#f8fafc',
  textDecoration: 'none',
};

const brandMarkStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: 6,
  background: 'linear-gradient(135deg, #2563eb, #06b6d4)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'white',
  fontSize: '0.875rem',
  fontWeight: 700,
};

const navRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: '0.25rem',
  flex: 1,
  marginLeft: '1.5rem',
};

const navLinkStyle = (active: boolean): React.CSSProperties => ({
  padding: '0.375rem 0.75rem',
  borderRadius: 6,
  fontSize: '0.875rem',
  color: active ? '#f8fafc' : '#cbd5e1',
  background: active ? 'rgba(255,255,255,0.08)' : 'transparent',
  textDecoration: 'none',
});

const userBoxStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  fontSize: '0.8125rem',
  color: '#cbd5e1',
};

const contentStyle: React.CSSProperties = {
  padding: '1.5rem',
  minHeight: 'calc(100vh - 56px)',
  background: '#f3f4f6',
};

export interface NavItem {
  to: string;
  label: string;
  /** Roles allowed to see this nav item. */
  roles?: ('clinician' | 'signoff' | 'info' | 'audit')[];
}

const NAV_ITEMS: NavItem[] = [
  { to: '/rules', label: '规则' },
  { to: '/versions', label: '版本' },
  { to: '/signoff', label: '签核', roles: ['signoff', 'info', 'audit'] },
  { to: '/adapters', label: '适配器', roles: ['info', 'audit'] },
  { to: '/audit', label: '审计', roles: ['audit'] },
];

export interface AppLayoutProps {
  children: ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div>
      <header style={headerStyle}>
        <Link to="/rules" style={brandStyle} aria-label="rx-policy-station">
          <span style={brandMarkStyle}>Rx</span>
          <span>rx-policy-station · 配置台</span>
        </Link>
        <nav style={navRowStyle} aria-label="主导航">
          {NAV_ITEMS.filter((it) => {
            if (!it.roles) return true;
            if (!user) return false;
            return it.roles.includes(user.role);
          }).map((it) => (
            <NavLink
              key={it.to}
              to={it.to}
              style={({ isActive }) => navLinkStyle(isActive)}
              data-testid={`nav-${it.to.replace(/\W+/g, '')}`}
            >
              {it.label}
            </NavLink>
          ))}
        </nav>
        {user ? (
          <div style={userBoxStyle}>
            <span>
              {user.displayName} · {ROLE_LABELS[user.role]} · 工号 {user.employeeId}
            </span>
            <Button
              variant="ghost"
              size="small"
              onClick={() => {
                logout();
                navigate('/login', { replace: true });
              }}
              style={{ color: '#f8fafc', borderColor: 'rgba(255,255,255,0.2)' }}
            >
              退出
            </Button>
          </div>
        ) : (
          <Button
            size="small"
            onClick={() => navigate('/login')}
            style={{ color: '#0f172a' }}
          >
            登录
          </Button>
        )}
      </header>
      <main style={contentStyle}>{children}</main>
      <ErrorToast />
    </div>
  );
}
