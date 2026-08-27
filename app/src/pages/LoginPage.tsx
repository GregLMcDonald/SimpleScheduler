import { useState, type FormEvent } from 'react';
import type { CognitoUser } from 'amazon-cognito-identity-js';
import { useAuth } from '../auth/AuthContext';
import { completeNewPassword, frenchAuthError, signIn } from '../auth/cognito';

export function LoginPage() {
  const { onSignedIn, loginMessage, clearLoginMessage } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [challengeUser, setChallengeUser] = useState<CognitoUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    clearLoginMessage();
    setBusy(true);
    try {
      const result = await signIn(email.trim(), password);
      if (result.kind === 'new-password-required') {
        setChallengeUser(result.user);
      } else {
        onSignedIn(result.user, result.session);
      }
    } catch (err) {
      setError(frenchAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleNewPassword(e: FormEvent) {
    e.preventDefault();
    if (!challengeUser) return;
    if (newPassword !== newPasswordConfirm) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const session = await completeNewPassword(challengeUser, newPassword);
      onSignedIn(challengeUser, session);
    } catch (err) {
      setError(frenchAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Horaire ECT</h1>
        <p className="login-subtitle">Planification des traitements ECT</p>

        {loginMessage && <div className="feedback feedback-info">{loginMessage}</div>}
        {error && (
          <div className="feedback feedback-error" role="alert">
            {error}
          </div>
        )}

        {!challengeUser ? (
          <form onSubmit={handleLogin}>
            <label className="field">
              <span>Courriel</span>
              <input
                type="email"
                name="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username"
                required
                autoFocus
              />
            </label>
            <label className="field">
              <span>Mot de passe</span>
              <input
                type="password"
                name="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Connexion…' : 'Se connecter'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleNewPassword}>
            <p className="login-hint">
              Première connexion — choisissez un nouveau mot de passe pour remplacer le mot de
              passe temporaire reçu par courriel.
            </p>
            <label className="field">
              <span>Nouveau mot de passe</span>
              <input
                type="password"
                name="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Confirmer le mot de passe</span>
              <input
                type="password"
                name="new-password-confirm"
                value={newPasswordConfirm}
                onChange={(e) => setNewPasswordConfirm(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
              />
            </label>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Enregistrement…' : 'Définir le mot de passe'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
