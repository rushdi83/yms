import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, logout, onSessionChange, refresh, type Site, type User } from './lib/api';
import { LoginPage } from './pages/Login';
import { YardPage } from './pages/Yard';
import { GatePage } from './pages/Gate';
import { TasksPage } from './pages/Tasks';
import { AppointmentsPage } from './pages/Appointments';
import { AuditPage } from './pages/Audit';
import { UsersPage } from './pages/Users';

const IDLE_LIMIT_MS = 15 * 60_000;

/**
 * TEMPORARY: skips the login page so the app's screens can be previewed without a backend.
 * The API still requires sign-in, so no real data is shown or changed. Set to false to restore login.
 */
const SKIP_LOGIN = true;
const PREVIEW_USER: User = {
  id: 'preview',
  email: 'preview@demo.local',
  name: 'Preview',
  role: 'ADMIN',
  authType: 'LOCAL',
  company: 'AHM',
  siteId: null,
  siteName: null,
};
const PREVIEW_SITE: Site = { id: 'preview-site', code: 'PREVIEW', name: 'Preview site', city: '', capacity: 0, dockCount: 0 };

interface Session {
  user: User;
  siteId: string;
  setSiteId: (id: string) => void;
  sites: Site[];
}
const SessionCtx = createContext<Session | null>(null);
export const useSession = () => {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('useSession outside session');
  return s;
};
export const can = (u: User, ...roles: User['role'][]) => roles.includes(u.role);

export function App() {
  if (SKIP_LOGIN) {
    return (
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/*" element={<Shell user={PREVIEW_USER} />} />
      </Routes>
    );
  }
  return <AppWithLogin />;
}

function AppWithLogin() {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    const off = onSessionChange(setUser);
    refresh().then((u) => setUser(u));
    return () => {
      off();
    };
  }, []);

  if (user === undefined) return <div className="login" aria-busy="true" />;
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/auth/callback" element={<SsoCallback />} />
      <Route path="/*" element={user ? <Shell user={user} /> : <Navigate to="/login" replace />} />
    </Routes>
  );
}

/** The SSO callback already set the refresh cookie; exchange it for an access token. */
function SsoCallback() {
  const nav = useNavigate();
  useEffect(() => {
    refresh().then((u) => nav(u ? '/' : '/login?sso=failed', { replace: true }));
  }, [nav]);
  return <div className="login" aria-busy="true" />;
}

function useIdleLogout() {
  useEffect(() => {
    if (SKIP_LOGIN) return;
    let timer = window.setTimeout(() => void logout(), IDLE_LIMIT_MS);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void logout(), IDLE_LIMIT_MS);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, []);
}

function Shell({ user }: { user: User }) {
  useIdleLogout();
  const sites = useQuery({
    queryKey: ['sites'],
    // Without a backend in preview mode, fall back to a placeholder site so the screens still render.
    queryFn: () => (SKIP_LOGIN ? api<Site[]>('/sites').catch(() => [PREVIEW_SITE]) : api<Site[]>('/sites')),
  });
  const [siteId, setSiteId] = useState<string>(user.siteId ?? '');
  useEffect(() => {
    if (!siteId && sites.data?.[0]) setSiteId(sites.data[0].id);
  }, [sites.data, siteId]);

  const isTransporter = user.role === 'TRANSPORTER';
  const links: { to: string; label: string; show: boolean }[] = [
    { to: '/', label: 'Yard map', show: !isTransporter },
    { to: '/gate', label: 'Gate in / out', show: !isTransporter },
    { to: '/tasks', label: 'PDI & maintenance', show: !isTransporter },
    { to: '/appointments', label: 'Truck appointments', show: true },
    { to: '/audit', label: 'Audit log', show: can(user, 'ADMIN', 'MANAGER', 'OPERATOR') },
    { to: '/users', label: 'Users, brands & access', show: can(user, 'ADMIN') },
  ];

  const ready = siteId && sites.data;
  return (
    <SessionCtx.Provider value={{ user, siteId, setSiteId, sites: sites.data ?? [] }}>
      <div className="shell">
        <header className="topbar">
          <span className="brand">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" />
              <rect x="14" y="3" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" />
              <rect x="14" y="14" width="7" height="7" />
            </svg>
            R.A Shihab Yard Management
          </span>
          {(sites.data?.length ?? 0) > 1 && (
            <label className="row" style={{ gap: 8, fontSize: 13, color: '#c9ced6' }}>
              Site
              <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {sites.data!.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="spacer" />
          <span className="who">
            {user.name} · {user.company} · {user.role.toLowerCase()}
          </span>
          {!SKIP_LOGIN && (
            <button type="button" onClick={() => void logout()}>
              Sign out
            </button>
          )}
        </header>
        <div className="body">
          <nav className="side" aria-label="Main">
            {links
              .filter((l) => l.show)
              .map((l) => (
                <NavLink key={l.to} to={l.to} end={l.to === '/'}>
                  {l.label}
                </NavLink>
              ))}
          </nav>
          <main className="content">
            {!ready ? (
              <p className="muted">{sites.isLoading ? 'Loading…' : 'No site is available for your account. Ask an administrator.'}</p>
            ) : (
              <Routes>
                <Route path="/" element={isTransporter ? <Navigate to="/appointments" replace /> : <YardPage />} />
                {!isTransporter && <Route path="/gate" element={<GatePage />} />}
                {!isTransporter && <Route path="/tasks" element={<TasksPage />} />}
                <Route path="/appointments" element={<AppointmentsPage />} />
                {can(user, 'ADMIN', 'MANAGER', 'OPERATOR') && <Route path="/audit" element={<AuditPage />} />}
                {can(user, 'ADMIN') && <Route path="/users" element={<UsersPage />} />}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            )}
          </main>
        </div>
      </div>
    </SessionCtx.Provider>
  );
}

export function Guard({ show, children }: { show: boolean; children: ReactNode }) {
  return show ? <>{children}</> : null;
}
