import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { CognitoUser, CognitoUserSession } from 'amazon-cognito-identity-js';
import { getCurrentSession, getUserPool } from './cognito';

export interface AuthContextValue {
  /** Email of the signed-in user, or null when signed out. */
  email: string | null;
  /** Cognito sub (a UUID, not PII) of the signed-in user — namespaces localStorage prefs. */
  sub: string | null;
  /** True until the initial session has been checked. */
  loading: boolean;
  /** Message shown on the login screen (e.g. expired session). */
  loginMessage: string | null;
  clearLoginMessage: () => void;
  /** Valid identity token (refreshed automatically when needed). */
  getIdToken: () => Promise<string>;
  /** Called by the login screen after a successful authentication. */
  onSignedIn: (user: CognitoUser, session: CognitoUserSession) => void;
  signOut: (message?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Local dev mode (VITE_LOCAL_DEV=1, dev server only — `import.meta.env.DEV` guards
// against it ever leaking into a production build): fixed identity, no Cognito.
export const LOCAL_DEV = import.meta.env.DEV && import.meta.env.VITE_LOCAL_DEV === '1';

/** Stand-in accounts — must match LOCAL_USERS in api/src/local.ts. */
export const LOCAL_USERS: readonly { email: string; sub: string }[] = [
  { email: 'dev@local', sub: 'local-dev-user' },
  { email: 'collegue@local', sub: 'local-dev-user-2' },
];
const LOCAL_USER_KEY = 'horaire.devUser';

function localUser(): { email: string; sub: string } {
  let wanted: string | null = null;
  try {
    wanted = localStorage.getItem(LOCAL_USER_KEY);
  } catch {
    // unavailable — default account
  }
  return LOCAL_USERS.find((u) => u.email === wanted) ?? LOCAL_USERS[0];
}

/** Switches the local dev account (dev only) and reloads so every hook restarts clean. */
export function switchLocalUser(email: string) {
  try {
    localStorage.setItem(LOCAL_USER_KEY, email);
  } catch {
    // ignore
  }
  window.location.reload();
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}

function emailFromSession(session: CognitoUserSession): string {
  const payload = session.getIdToken().payload as Record<string, unknown>;
  return (payload['email'] as string) ?? (payload['cognito:username'] as string) ?? '';
}

function subFromSession(session: CognitoUserSession): string | null {
  const payload = session.getIdToken().payload as Record<string, unknown>;
  return (payload['sub'] as string) ?? null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(LOCAL_DEV ? localUser().email : null);
  const [sub, setSub] = useState<string | null>(LOCAL_DEV ? localUser().sub : null);
  const [loading, setLoading] = useState(!LOCAL_DEV);
  const [loginMessage, setLoginMessage] = useState<string | null>(null);

  const signOut = useCallback((message?: string) => {
    if (LOCAL_DEV) return; // no session to end; the dev identity is fixed
    try {
      getUserPool().getCurrentUser()?.signOut();
    } catch {
      // missing config — nothing to do
    }
    setEmail(null);
    setSub(null);
    setLoginMessage(message ?? null);
  }, []);

  // Existing session on load.
  useEffect(() => {
    if (LOCAL_DEV) return;
    let cancelled = false;
    getCurrentSession()
      .then((res) => {
        if (!cancelled && res) {
          setEmail(emailFromSession(res.session));
          setSub(subFromSession(res.session));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const getIdToken = useCallback(async (): Promise<string> => {
    if (LOCAL_DEV) return `dev:${localUser().email}`;
    const res = await getCurrentSession();
    if (!res) {
      signOut('Votre session est expirée. Veuillez vous reconnecter.');
      throw new Error('Session expirée');
    }
    return res.session.getIdToken().getJwtToken();
  }, [signOut]);

  const onSignedIn = useCallback((_user: CognitoUser, session: CognitoUserSession) => {
    setLoginMessage(null);
    setEmail(emailFromSession(session));
    setSub(subFromSession(session));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      email,
      sub,
      loading,
      loginMessage,
      clearLoginMessage: () => setLoginMessage(null),
      getIdToken,
      onSignedIn,
      signOut,
    }),
    [email, sub, loading, loginMessage, getIdToken, onSignedIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
