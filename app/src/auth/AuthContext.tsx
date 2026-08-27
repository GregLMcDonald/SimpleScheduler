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
  /** Courriel de l'utilisateur connecté, ou null si déconnecté. */
  email: string | null;
  /** Vrai tant que la session initiale n'a pas été vérifiée. */
  loading: boolean;
  /** Message affiché sur l'écran de connexion (ex.: session expirée). */
  loginMessage: string | null;
  clearLoginMessage: () => void;
  /** Jeton d'identité valide (rafraîchi automatiquement au besoin). */
  getIdToken: () => Promise<string>;
  /** Appelé par l'écran de connexion après une authentification réussie. */
  onSignedIn: (user: CognitoUser, session: CognitoUserSession) => void;
  signOut: (message?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé sous <AuthProvider>');
  return ctx;
}

function emailFromSession(session: CognitoUserSession): string {
  const payload = session.getIdToken().payload as Record<string, unknown>;
  return (payload['email'] as string) ?? (payload['cognito:username'] as string) ?? '';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginMessage, setLoginMessage] = useState<string | null>(null);

  const signOut = useCallback((message?: string) => {
    try {
      getUserPool().getCurrentUser()?.signOut();
    } catch {
      // config manquante — rien à faire
    }
    setEmail(null);
    setLoginMessage(message ?? null);
  }, []);

  // Session existante au chargement.
  useEffect(() => {
    let cancelled = false;
    getCurrentSession()
      .then((res) => {
        if (!cancelled && res) setEmail(emailFromSession(res.session));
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
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      email,
      loading,
      loginMessage,
      clearLoginMessage: () => setLoginMessage(null),
      getIdToken,
      onSignedIn,
      signOut,
    }),
    [email, loading, loginMessage, getIdToken, onSignedIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
