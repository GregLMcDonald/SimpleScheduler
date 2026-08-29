import { useState, type FormEvent } from 'react';
import type { CognitoUser } from 'amazon-cognito-identity-js';
import { useAuth } from '../auth/AuthContext';
import {
  completeNewPassword,
  confirmForgotPassword,
  forgotPassword,
  frenchAuthError,
  signIn,
} from '../auth/cognito';
import { PasswordInput } from '../components/PasswordInput';

type View = 'login' | 'new-password' | 'reset-request' | 'reset-confirm';

export function LoginPage() {
  const { onSignedIn, loginMessage, clearLoginMessage } = useAuth();
  const [view, setView] = useState<View>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [challengeUser, setChallengeUser] = useState<CognitoUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function switchView(next: View) {
    setView(next);
    setError(null);
    setInfo(null);
    setNewPassword('');
    setNewPasswordConfirm('');
    setResetCode('');
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    clearLoginMessage();
    setBusy(true);
    try {
      const result = await signIn(email.trim(), password);
      if (result.kind === 'new-password-required') {
        setChallengeUser(result.user);
        switchView('new-password');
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

  async function handleResetRequest(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await forgotPassword(email.trim());
    } catch {
      // Same neutral message either way — the pool hides user existence
      // (prevent_user_existence_errors), the UI must not reveal it either.
    } finally {
      setBusy(false);
    }
    setInfo(
      'Si un compte existe pour ce courriel, un code de réinitialisation a été envoyé. Vérifiez votre boîte de réception.',
    );
    setView('reset-confirm');
  }

  async function handleResetConfirm(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== newPasswordConfirm) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await confirmForgotPassword(email.trim(), resetCode.trim(), newPassword);
      switchView('login');
      setInfo('Mot de passe réinitialisé. Vous pouvez maintenant vous connecter.');
      setPassword('');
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
        {info && <div className="feedback feedback-info">{info}</div>}
        {error && (
          <div className="feedback feedback-error" role="alert">
            {error}
          </div>
        )}

        {view === 'login' && (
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
              <PasswordInput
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
            <button
              type="button"
              className="btn-link login-forgot"
              onClick={() => switchView('reset-request')}
            >
              Mot de passe oublié ?
            </button>
          </form>
        )}

        {view === 'new-password' && (
          <form onSubmit={handleNewPassword}>
            <p className="login-hint">
              Première connexion — choisissez un nouveau mot de passe pour remplacer le mot de
              passe temporaire reçu par courriel.
            </p>
            <label className="field">
              <span>Nouveau mot de passe</span>
              <PasswordInput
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
              <PasswordInput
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

        {view === 'reset-request' && (
          <form onSubmit={handleResetRequest}>
            <p className="login-hint">
              Entrez votre courriel : un code de réinitialisation vous sera envoyé.
            </p>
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
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Envoi…' : 'Envoyer le code'}
            </button>
            <button type="button" className="btn-link login-forgot" onClick={() => switchView('login')}>
              Retour à la connexion
            </button>
          </form>
        )}

        {view === 'reset-confirm' && (
          <form onSubmit={handleResetConfirm}>
            <p className="login-hint">
              Entrez le code reçu par courriel et choisissez un nouveau mot de passe.
            </p>
            <label className="field">
              <span>Code de réinitialisation</span>
              <input
                type="text"
                name="reset-code"
                inputMode="numeric"
                value={resetCode}
                onChange={(e) => setResetCode(e.target.value)}
                autoComplete="one-time-code"
                required
                autoFocus
              />
            </label>
            <label className="field">
              <span>Nouveau mot de passe</span>
              <PasswordInput
                name="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
              />
            </label>
            <label className="field">
              <span>Confirmer le mot de passe</span>
              <PasswordInput
                name="new-password-confirm"
                value={newPasswordConfirm}
                onChange={(e) => setNewPasswordConfirm(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
              />
            </label>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Réinitialisation…' : 'Réinitialiser le mot de passe'}
            </button>
            <button type="button" className="btn-link login-forgot" onClick={() => switchView('login')}>
              Retour à la connexion
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
