import { ReactNode } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { AuthProvider, RequireRole, useAuth } from './auth';
import { LoginPage } from './auth/LoginPage';
import { RulesListPage } from './pages/RulesListPage';
import { RuleDetailPage } from './pages/RuleDetailPage';
import { RuleEditorPage } from './pages/RuleEditorPage';
import { VersionTreePage } from './pages/VersionTreePage';
import { SignoffPage } from './pages/SignoffPage';
import { SignoffHistoryPage } from './pages/SignoffHistoryPage';
import { AdaptersPage } from './pages/AdaptersPage';
import { AuditPage } from './pages/AuditPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ForbiddenPage } from './pages/ForbiddenPage';

/**
 * Wraps the page tree in AppLayout while requiring any authenticated user.
 * Public routes (e.g. /login) skip this via the routes definition.
 */
function ProtectedShell({ children }: { children: ReactNode }) {
  return (
    <AppLayout>
      <RequireRole allowed={['clinician', 'signoff', 'info', 'audit']}>{children}</RequireRole>
    </AppLayout>
  );
}

/**
 * Smart default route: send to /rules when logged in, /login otherwise.
 */
function HomeRedirect() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <Navigate to="/rules" replace />;
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/403" element={<ProtectedShell><ForbiddenPage /></ProtectedShell>} />
          <Route
            path="/rules"
            element={
              <ProtectedShell>
                <RulesListPage />
              </ProtectedShell>
            }
          />
          <Route
            path="/rules/new/edit"
            element={
              <ProtectedShell>
                <RuleEditorPage />
              </ProtectedShell>
            }
          />
          <Route
            path="/rules/:ruleId"
            element={
              <ProtectedShell>
                <RuleDetailPage />
              </ProtectedShell>
            }
          />
          <Route
            path="/rules/:ruleId/edit"
            element={
              <ProtectedShell>
                <RuleEditorPage />
              </ProtectedShell>
            }
          />
          <Route
            path="/versions"
            element={
              <ProtectedShell>
                <RequireRole allowed={['clinician', 'signoff', 'info', 'audit']}>
                  <VersionTreePage />
                </RequireRole>
              </ProtectedShell>
            }
          />
          <Route
            path="/signoff"
            element={
              <ProtectedShell>
                <RequireRole allowed={['signoff', 'info', 'audit']}>
                  <SignoffPage />
                </RequireRole>
              </ProtectedShell>
            }
          />
          <Route
            path="/signoff/history"
            element={
              <ProtectedShell>
                <RequireRole allowed={['signoff', 'info', 'audit']}>
                  <SignoffHistoryPage />
                </RequireRole>
              </ProtectedShell>
            }
          />
          <Route
            path="/adapters"
            element={
              <ProtectedShell>
                <RequireRole allowed={['info', 'audit']}>
                  <AdaptersPage />
                </RequireRole>
              </ProtectedShell>
            }
          />
          <Route
            path="/audit"
            element={
              <ProtectedShell>
                <RequireRole allowed={['audit']}>
                  <AuditPage />
                </RequireRole>
              </ProtectedShell>
            }
          />
          <Route
            path="*"
            element={
              <ProtectedShell>
                <NotFoundPage />
              </ProtectedShell>
            }
          />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
