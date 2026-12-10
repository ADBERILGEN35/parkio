/**
 * Mirrors auth-service `AuthUserStatus`. `frontend/scripts/contracts/enum-labels.mjs` checks that
 * this list and the enum name the same constants, each with an admin label (#809).
 */
export const AUTH_USER_STATUSES = [
  'PENDING_VERIFICATION',
  'ACTIVE',
  'SUSPENDED',
  'BANNED',
  'ERASURE_IN_PROGRESS',
  'ERASED',
] as const;

export type AuthUserStatus = (typeof AUTH_USER_STATUSES)[number];

export const AUTH_ROLE_NAMES = ['USER', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'] as const;

export type AuthRoleName = (typeof AUTH_ROLE_NAMES)[number];

export interface User {
  id: string;
  email: string;
  status: AuthUserStatus;
  roles: AuthRoleName[];
}

export interface AuthResponse {
  accessToken: string | null;
  tokenType: 'Bearer';
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  /**
   * Raw refresh token. Present ONLY for native mobile clients (requests sent with
   * the `X-Parkio-Client: mobile` header); the backend omits this field entirely
   * for web responses, where the refresh token is carried by an HttpOnly cookie.
   */
  refreshToken?: string | null;
  user: User;
  /**
   * CSRF token for the cookie transport (web only): sent back as the `X-XSRF-TOKEN` header on
   * cookie refresh/logout and checked against the HttpOnly XSRF-TOKEN cookie. Absent for native
   * clients, which carry the refresh token in the body.
   */
  csrfToken?: string | null;
}

/** `GET /auth/csrf`: the current CSRF token for the cookie transport (the cookie is (re)issued too). */
export interface CsrfTokenResponse {
  token: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  locale?: 'tr' | 'en' | null;
  inviteToken?: string | null;
  /**
   * The name typed on the registration form, checked like the profile's display name. Optional:
   * auth-service hands it to the new profile, and an older one ignores it.
   */
  displayName?: string | null;
}

/**
 * `POST /auth/appeal-session`: the password of a SUSPENDED account opens a short appeal session.
 * Every other account state is answered as sign-in answers it; an ACTIVE account with the right
 * password gets 409 `ACCOUNT_NOT_SUSPENDED`.
 */
export interface AppealSessionRequest {
  email: string;
  password: string;
}

/**
 * The appeal session answer: the sign-in shape with `user.status` SUSPENDED and an access token
 * that only reads the decisions about the account and files an appeal. It has no refresh token,
 * and it must never be stored as the app's session.
 */
export type AppealSessionResponse = AuthResponse;

/** `POST /auth/reset-password/check`: 204 while the link can be used, 400 INVALID_RESET_TOKEN otherwise. */
export interface ResetPasswordCheckRequest {
  token: string;
}

export interface VerifyEmailRequest {
  token: string;
}

export interface ResendVerificationRequest {
  email: string;
  locale?: 'tr' | 'en' | null;
}

export interface ForgotPasswordRequest {
  email: string;
  locale?: 'tr' | 'en' | null;
}

export interface ResetPasswordRequest {
  token: string;
  newPassword: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

/** Native-only body for refresh and logout; browsers send no body and use the HttpOnly cookie. */
export interface MobileTokenRequest {
  refreshToken: string;
}

export type RefreshTokenRequest = MobileTokenRequest | undefined;

/**
 * Body of `POST /auth/logout`. A native app sends its refresh token (a browser uses the HttpOnly
 * cookie and may send no body); either may name the account it expects to sign out. auth-service
 * then revokes nothing when the token belongs to another account; an older server ignores the field.
 */
export interface LogoutBody {
  refreshToken?: string;
  expectedUserId?: string;
}

export type LogoutRequest = LogoutBody | undefined;

/**
 * What a sign-out did: `revoked: false` only when auth-service kept the session because it belongs to
 * another account than the one expected (`{ "revoked": false }`). Its usual answer (204 without a
 * body), and any other success, mean `true`. (The web's own `LogoutResult` in `auth/session.ts` is
 * another type: whether the web's sign-out reached the server.)
 */
export interface LogoutOutcome {
  revoked: boolean;
}
export const REGISTRATION_MODES = ['CLOSED', 'INVITE', 'OPEN'] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];
export interface RegistrationModeResponse {
  mode: RegistrationMode;
}

/**
 * Mirrors auth-service `AuthUserStatus#isErasureLocked`: an account being deleted or deleted, which
 * refuses suspend, reactivate, resend verification and role grants.
 */
export const ERASURE_LOCKED_USER_STATUSES: readonly AuthUserStatus[] = ['ERASURE_IN_PROGRESS', 'ERASED'];

export function isErasureLockedUserStatus(status: AuthUserStatus): boolean {
  return ERASURE_LOCKED_USER_STATUSES.includes(status);
}
