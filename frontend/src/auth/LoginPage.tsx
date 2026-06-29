import { FormEvent, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth, ALL_ROLES, Role, ROLE_LABELS } from './AuthProvider';
import { Button } from '../components/Button';
import { Card } from '../components/Card';

const containerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 'calc(100vh - 56px)',
  padding: '1.5rem',
};

const formRowStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
  marginBottom: '1rem',
};

const inputStyle: React.CSSProperties = {
  padding: '0.5rem 0.75rem',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  fontSize: '0.875rem',
  outline: 'none',
};

const roleRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '0.5rem',
  marginBottom: '1rem',
};

const roleChipStyle = (active: boolean): React.CSSProperties => ({
  padding: '0.5rem 0.75rem',
  border: active ? '2px solid #2563eb' : '1px solid #d1d5db',
  background: active ? '#dbeafe' : '#ffffff',
  color: '#111827',
  borderRadius: 6,
  fontSize: '0.875rem',
  cursor: 'pointer',
  textAlign: 'center',
  fontWeight: 500,
});

interface LocationStateWithRedirect {
  from?: { pathname?: string };
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [employeeId, setEmployeeId] = useState('pharm-001');
  const [displayName, setDisplayName] = useState('王临床');
  const [role, setRole] = useState<Role>('clinician');

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!employeeId.trim()) return;
    login({ employeeId, displayName, role });
    const state = location.state as LocationStateWithRedirect | null;
    const redirectTo = state?.from?.pathname ?? '/rules';
    navigate(redirectTo, { replace: true });
  };

  return (
    <div style={containerStyle}>
      <Card title="登录 rx-policy-station 配置台" style={{ maxWidth: 460, width: '100%' }}>
        <p style={{ fontSize: '0.875rem', color: '#6b7280', margin: '0 0 1.25rem' }}>
          演示用本地登录 — 工号、姓名、角色均仅写入 localStorage，不接入真实 SSO / LDAP。
        </p>
        <form onSubmit={onSubmit}>
          <div style={formRowStyle}>
            <label htmlFor="emp" style={{ fontSize: '0.8125rem', color: '#374151', fontWeight: 500 }}>
              工号
            </label>
            <input
              id="emp"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              style={inputStyle}
              required
              autoComplete="username"
            />
          </div>
          <div style={formRowStyle}>
            <label
              htmlFor="name"
              style={{ fontSize: '0.8125rem', color: '#374151', fontWeight: 500 }}
            >
              姓名（仅显示用）
            </label>
            <input
              id="name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              style={inputStyle}
              autoComplete="name"
            />
          </div>
          <div style={formRowStyle}>
            <label style={{ fontSize: '0.8125rem', color: '#374151', fontWeight: 500 }}>
              角色
            </label>
            <div style={roleRowStyle}>
              {ALL_ROLES.map((r) => (
                <div
                  key={r}
                  role="button"
                  tabIndex={0}
                  onClick={() => setRole(r)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setRole(r);
                    }
                  }}
                  style={roleChipStyle(role === r)}
                  data-testid={`role-chip-${r}`}
                >
                  {ROLE_LABELS[r]}
                </div>
              ))}
            </div>
          </div>
          <Button type="submit" block>
            进入配置台
          </Button>
        </form>
      </Card>
    </div>
  );
}
