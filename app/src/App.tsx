import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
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

  // Fermer le menu mobile au changement de route (tap sur un lien)
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  // Fermer sur clic à l'extérieur et sur Échap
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

          {/* Navigation bureau */}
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

          {/* Bouton hamburger (petits écrans) */}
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

        {/* Menu déroulant mobile */}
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
