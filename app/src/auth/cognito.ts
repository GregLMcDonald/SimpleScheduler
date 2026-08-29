import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
  CognitoUserSession,
} from 'amazon-cognito-identity-js';

const poolId = import.meta.env.VITE_COGNITO_USER_POOL_ID as string | undefined;
const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined;

let pool: CognitoUserPool | null = null;

export function getUserPool(): CognitoUserPool {
  if (!pool) {
    if (!poolId || !clientId) {
      throw new Error(
        'Configuration Cognito manquante (VITE_COGNITO_USER_POOL_ID / VITE_COGNITO_CLIENT_ID).',
      );
    }
    pool = new CognitoUserPool({ UserPoolId: poolId, ClientId: clientId });
  }
  return pool;
}

export type SignInResult =
  | { kind: 'success'; user: CognitoUser; session: CognitoUserSession }
  | { kind: 'new-password-required'; user: CognitoUser };

/** SRP sign-in; may require a new password (first login). */
export function signIn(email: string, password: string): Promise<SignInResult> {
  const user = new CognitoUser({ Username: email, Pool: getUserPool() });
  const details = new AuthenticationDetails({ Username: email, Password: password });
  return new Promise((resolve, reject) => {
    user.authenticateUser(details, {
      onSuccess: (session) => resolve({ kind: 'success', user, session }),
      onFailure: (err) => reject(err),
      newPasswordRequired: () => resolve({ kind: 'new-password-required', user }),
    });
  });
}

/** Answers the NEW_PASSWORD_REQUIRED challenge. */
export function completeNewPassword(
  user: CognitoUser,
  newPassword: string,
): Promise<CognitoUserSession> {
  return new Promise((resolve, reject) => {
    user.completeNewPasswordChallenge(newPassword, {}, {
      onSuccess: (session) => resolve(session),
      onFailure: (err) => reject(err),
    });
  });
}

/** Starts the self-service reset: Cognito emails a verification code. */
export function forgotPassword(email: string): Promise<void> {
  const user = new CognitoUser({ Username: email, Pool: getUserPool() });
  return new Promise((resolve, reject) => {
    user.forgotPassword({
      onSuccess: () => resolve(),
      onFailure: (err) => reject(err),
      // Called instead of onSuccess when a delivery medium is returned.
      inputVerificationCode: () => resolve(),
    });
  });
}

/** Completes the reset with the emailed code and the new password. */
export function confirmForgotPassword(
  email: string,
  code: string,
  newPassword: string,
): Promise<void> {
  const user = new CognitoUser({ Username: email, Pool: getUserPool() });
  return new Promise((resolve, reject) => {
    user.confirmPassword(code, newPassword, {
      onSuccess: () => resolve(),
      onFailure: (err) => reject(err),
    });
  });
}

/**
 * Current session of the remembered user (localStorage); the library
 * refreshes automatically with the refresh token if the token is expired.
 */
export function getCurrentSession(): Promise<{
  user: CognitoUser;
  session: CognitoUserSession;
} | null> {
  const user = getUserPool().getCurrentUser();
  if (!user) return Promise.resolve(null);
  return new Promise((resolve) => {
    user.getSession((err: Error | null, session: CognitoUserSession | null) => {
      if (err || !session || !session.isValid()) {
        resolve(null);
      } else {
        resolve({ user, session });
      }
    });
  });
}

/** Cognito error message in French (user-facing). */
export function frenchAuthError(err: unknown): string {
  const e = err as { code?: string; name?: string; message?: string };
  const code = e?.code ?? e?.name ?? '';
  switch (code) {
    case 'NotAuthorizedException':
      return 'Courriel ou mot de passe incorrect.';
    case 'UserNotFoundException':
      return 'Aucun compte associé à ce courriel.';
    case 'PasswordResetRequiredException':
      return 'Une réinitialisation du mot de passe est requise. Contactez un administrateur.';
    case 'UserNotConfirmedException':
      return 'Ce compte n’est pas encore confirmé.';
    case 'InvalidPasswordException':
      return 'Le mot de passe ne respecte pas les exigences de sécurité.';
    case 'CodeMismatchException':
      return 'Code de réinitialisation invalide.';
    case 'ExpiredCodeException':
      return 'Ce code de réinitialisation est expiré. Demandez un nouveau code.';
    case 'InvalidParameterException':
      return 'Paramètres invalides. Vérifiez les champs saisis.';
    case 'LimitExceededException':
    case 'TooManyRequestsException':
      return 'Trop de tentatives. Réessayez dans quelques minutes.';
    case 'NetworkError':
      return 'Erreur réseau. Vérifiez votre connexion.';
    default:
      return e?.message ? `Erreur : ${e.message}` : 'Une erreur inattendue est survenue.';
  }
}
