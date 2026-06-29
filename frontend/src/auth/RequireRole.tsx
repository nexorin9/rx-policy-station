import { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Role, useAuth } from './AuthProvider';

export interface RequireRoleProps {
  /** Roles allowed to view the children. */
  allowed: Role[];
  children: ReactNode;
}

/**
 * Route guard. Redirects to /login when unauthenticated, and to /403 when
 * the role is not allowed. Children render only when the guard passes.
 */
export function RequireRole({ allowed, children }: RequireRoleProps) {
  const { user, canAccess } = useAuth();
  const location = useLocation();

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  if (!canAccess(allowed)) {
    return <Navigate to="/403" replace />;
  }
  return <>{children}</>;
}
