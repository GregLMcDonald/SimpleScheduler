import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { Loading } from './components/Feedback';
import { LoginPage } from './pages/LoginPage';
import { SchedulePage } from './pages/SchedulePage';
import { PatientsPage } from './pages/PatientsPage';
import { PrintPage } from './pages/PrintPage';
import { AuditPage } from './pages/AuditPage';
import { SettingsPage } from './pages/SettingsPage';

function AppShell() {
  const { email, signOut } = useAuth();
  return (
    <div className="app">
      <header className="topnav no-print">
        <div className="topnav-inner">
          <span className="brand">Horaire ECT</span>
          <nav className="nav-links" aria-label="Navigation principale">
            <NavLink to="/" end>
              Horaire
            </NavLink>
            <NavLink to="/patients">Patients</NavLink>
            <NavLink to="/impression">Impression</NavLink>
            <NavLink to="/historique">Historique</NavLink>
            <NavLink to="/reglages">Réglages</NavLink>
          </nav>
          <div className="nav-user">
            <span className="nav-email" title={email ?? undefined}>
              {email}
            </span>
            <button type="button" className="btn btn-secondary" onClick={() => signOut()}>
              Déconnexion
            </button>
          </div>
        </div>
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
