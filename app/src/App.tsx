import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LOCAL_DEV, LOCAL_USERS, switchLocalUser, useAuth } from './auth/AuthContext';
import { Loading } from './components/Feedback';
import { LoginPage } from './pages/LoginPage';
import { SchedulePage } from './pages/SchedulePage';
import { PatientsPage } from './pages/PatientsPage';
import { PrintPage } from './pages/PrintPage';
import { AuditPage } from './pages/AuditPage';
import { SettingsPage } from './pages/SettingsPage';

const NAV_ITEMS: { to: string; label: string; end?: boolean }[] = [
  { to: '/', label: 'Horaire', end: true },
  { to: '/patients', label: 'Patients' },
  { to: '/impression', label: 'Impression' },
  { to: '/historique', label: 'Historique' },
  { to: '/reglages', label: 'Réglages' },
];

function AppShell() {
  const { email, signOut } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const navRef = useRef<HTMLElement | null>(null);
  const location = useLocation();

  // Close the mobile menu on route change (tap on a link)
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  // Close on outside click and on Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && navRef.current && navRef.current.contains(t)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className="app">
      <header className="topnav no-print" ref={navRef}>
        <div className="topnav-inner">
          <span className="brand">Horaire ECT</span>
          {LOCAL_DEV && (
            <label className="dev-banner" title="Données locales — aucun lien avec la production">
              DEV<span className="dev-banner-full"> LOCAL</span>
              <select
                value={email ?? ''}
                onChange={(e) => switchLocalUser(e.target.value)}
                aria-label="Compte de développement"
              >
                {LOCAL_USERS.map((u) => (
                  <option key={u.email} value={u.email}>
                    {u.email}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Desktop navigation */}
          <nav className="nav-links" aria-label="Navigation principale">
            {NAV_ITEMS.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end}>
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-user">
            <span className="nav-email" title={email ?? undefined}>
              {email}
            </span>
            <button type="button" className="btn btn-secondary" onClick={() => signOut()}>
              Déconnexion
            </button>
          </div>

          {/* Hamburger button (small screens) */}
          <button
            type="button"
            className="nav-burger"
            aria-label="Menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span className="nav-burger-icon" aria-hidden="true">
              {menuOpen ? '✕' : '☰'}
            </span>
          </button>
        </div>

        {/* Mobile dropdown menu */}
        {menuOpen && (
          <nav className="nav-sheet" aria-label="Navigation principale">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className="nav-sheet-link"
                onClick={() => setMenuOpen(false)}
              >
                {item.label}
              </NavLink>
            ))}
            <div className="nav-sheet-footer">
              <span className="nav-sheet-email" title={email ?? undefined}>
                {email}
              </span>
              <button type="button" className="btn btn-secondary" onClick={() => signOut()}>
                Déconnexion
              </button>
            </div>
          </nav>
        )}
      </header>
      <main className="page">
        <Routes>
          <Route path="/" element={<SchedulePage />} />
          <Route path="/patients" element={<PatientsPage />} />
          <Route path="/impression" element={<PrintPage />} />
          <Route path="/historique" element={<AuditPage />} />
          <Route path="/reglages" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export function App() {
  const { email, loading } = useAuth();
  if (loading) {
    return (
      <div className="login-screen">
        <Loading label="Vérification de la session…" />
      </div>
    );
  }
  if (!email) {
    return <LoginPage />;
  }
  return <AppShell />;
}
