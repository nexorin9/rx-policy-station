import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

/**
 * Role enum — mirrors backend task 9/21 access guards.
 *  - clinician : clinical pharmacist / author of rules
 *  - signoff   : chief pharmacist / approver
 *  - info      : information department / force retire
 *  - audit     : compliance / read-only audit access
 */
export type Role = 'clinician' | 'signoff' | 'info' | 'audit';

export const ALL_ROLES: Role[] = ['clinician', 'signoff', 'info', 'audit'];

export const ROLE_LABELS: Record<Role, string> = {
  clinician: '临床药师',
  signoff: '主任药师 / 签核',
  info: '信息科',
  audit: '审计 / 飞检',
};

export interface AuthUser {
  /** 工号 — stored in localStorage; never used for real SSO. */
  employeeId: string;
  /** 姓名 (display) — free text in the stub. */
  displayName: string;
  role: Role;
  /** ISO timestamp of login. */
  loggedInAt: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  /** Persist user to localStorage and set in state. */
  login: (input: { employeeId: string; displayName: string; role: Role }) => void;
  /** Drop the user from state and clear localStorage. */
  logout: () => void;
  /** True when current user is allowed to view a given route key. */
  canAccess: (allowed: Role[] | 'public' | 'authenticated') => boolean;
}

const STORAGE_KEY = 'rxps.auth.user';

const AuthContext = createContext<AuthContextValue | null>(null);

function readUserFromStorage(): AuthUser | null {
  const ls = resolveStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUser;
    if (
      typeof parsed?.employeeId === 'string' &&
      typeof parsed?.displayName === 'string' &&
      ALL_ROLES.includes(parsed.role) &&
      typeof parsed?.loggedInAt === 'string'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeUserToStorage(user: AuthUser | null) {
  const ls = resolveStorage();
  if (!ls) return;
  if (!user) {
    ls.removeItem(STORAGE_KEY);
    return;
  }
  ls.setItem(STORAGE_KEY, JSON.stringify(user));
}

/**
 * Resolve a working localStorage reference. Mirrors the helper in
 * api/client.ts so the auth surface and the API surface share one
 * resolution strategy.
 */
function resolveStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as { localStorage?: Storage };
    return g.localStorage ?? null;
  }
  return null;
}

export interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setUser(readUserFromStorage());
    setHydrated(true);
  }, []);

  const login = useCallback<AuthContextValue['login']>((input) => {
    const next: AuthUser = {
      employeeId: input.employeeId.trim(),
      displayName: input.displayName.trim() || input.employeeId.trim(),
      role: input.role,
      loggedInAt: new Date().toISOString(),
    };
    writeUserToStorage(next);
    setUser(next);
  }, []);

  const logout = useCallback<AuthContextValue['logout']>(() => {
    writeUserToStorage(null);
    setUser(null);
  }, []);

  const canAccess = useCallback<AuthContextValue['canAccess']>(
    (allowed) => {
      if (allowed === 'public') return true;
      if (allowed === 'authenticated') return user !== null;
      if (!user) return false;
      return allowed.includes(user.role);
    },
    [user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, login, logout, canAccess }),
    [user, login, logout, canAccess],
  );

  // Subscribe to backend-issued forced-logout events (e.g. 401 from API).
  // Hook order rule: hooks must run unconditionally on every render, so
  // this useEffect is placed above the hydration early-return.
  useEffect(() => {
    return attachForcedLogoutListener(() => {
      writeUserToStorage(null);
      setUser(null);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Avoid SSR/CSR mismatch: until hydration finishes, render nothing that
  // depends on the user state. The router will redirect to /login if needed.
  if (!hydrated) {
    return <div style={{ padding: '2rem', color: '#6b7280' }}>正在加载配置台…</div>;
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Side-effect listener: when apiRequest detects a 401 from the backend,
// it dispatches a `rxps:auth:logout` event. Any mount of AuthProvider
// wires its own listener that drops the user. The router's route guard
// then redirects to /login. Defining the listener here (rather than in
// main.tsx) keeps the dependency local to the auth surface.
export function attachForcedLogoutListener(logout: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => undefined;
  }
  const handler = (): void => {
    try {
      logout();
    } catch {
      /* swallow */
    }
  };
  window.addEventListener('rxps:auth:logout', handler);
  return () => window.removeEventListener('rxps:auth:logout', handler);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
