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
  const [email, setEmail] = useState<string | null>(null);
  const [sub, setSub] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginMessage, setLoginMessage] = useState<string | null>(null);

  const signOut = useCallback((message?: string) => {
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
