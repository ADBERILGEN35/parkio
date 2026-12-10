import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';
import { CORRELATION_HEADER, createCorrelationId } from './correlation';
import { AccountNotActiveError, getAxiosParkioError, toSdkError, UnauthorizedError } from './errors';
import type { TokenStorage } from './token-storage';

export interface ApiClientOptions {
  baseURL: string;
  tokenStorage: TokenStorage;
  /**
   * Called when a 401 cannot be recovered: the refresh handler found the session gone (it
   * resolved `null` or rejected with a 401). The app should hard-logout. Never called for a
   * transient refresh failure. Nor, with `sessionGeneration`, for a request whose session had
   * ended by the time its 401 arrived, or ended while the refresh ran: that request fails with its
   * own 401 instead (#786).
   */
  onAuthFailure?: () => void;
  /**
   * Called on a 403 for an account that is not active (the gateway's ACCOUNT_NOT_ACTIVE or
   * auth-service's USER_NOT_ACTIVE) — app should enter the suspended state. With
   * `sessionGeneration`, not called for a request whose session had ended or been replaced by the
   * time its 403 arrived, a refresh call included: that request fails with its 403 all the same,
   * and the session the app has now stays as it is (#801).
   */
  onAccountNotActive?: () => void;
  /**
   * Static headers stamped on every request. The native app uses this to send
   * `X-Parkio-Client: mobile`, which switches the backend to the body-based
   * refresh-token transport. Web omits it and keeps the cookie flow.
   */
  defaultHeaders?: Record<string, string>;
  /**
   * The app's session generation: a value that changes whenever its session starts or ends (a
   * sign-in, a sign-out), and stays when a refresh only rotates the token. A request records it
   * when it is sent, and a 401 acts only on that session:
   * - if the value has changed by the time the 401 arrives, the request fails with its own 401,
   *   with no refresh and no `onAuthFailure` (#786);
   * - if it changes while the refresh runs, and the refresh then returns a token, `null` or a 401,
   *   the request also fails with its own 401 and no `onAuthFailure`: it is never replayed under
   *   another session (#777), and the session the app has now is not ended for it (#786). A
   *   transient refresh error (offline, timeout, 5xx, 429) still fails it with that error.
   * A 403 for an account that is not active follows the same rule (#801): when its request's
   * session has ended or been replaced by the time it arrives, a refresh call's included, the
   * request fails with its 403 and `onAccountNotActive` is not called (see there).
   * Without it, a 401 refreshes and the request is replayed under whatever session the refresh
   * returns, and every such 403 calls `onAccountNotActive`, as before.
   */
  sessionGeneration?: () => number;
}

type RefreshHandler = () => Promise<string | null>;

/**
 * Opt-in identity binding for a single request whose payload belongs to one
 * specific account (e.g. registration-captured profile fields). Unbound
 * requests keep the default behaviour: Authorization is read from token
 * storage when the request interceptor runs, and a 401 is retried once with
 * whatever token the shared refresh returns (a 401 `INVALID_CREDENTIALS` is
 * never refreshed or retried, see `isFailedPasswordCheck`).
 *
 * A bound request instead:
 * - is stamped with `accessToken` (captured when the caller verified the
 *   identity), never with a token that replaced it in storage meanwhile;
 * - after a 401 and a successful shared refresh, is retried only when
 *   `allowRetry(refreshedAccessToken)` confirms the refreshed session is still
 *   the same identity. Without `allowRetry` it is never retried.
 */
export interface RequestAuthBinding {
  readonly accessToken: string;
  readonly allowRetry?: (refreshedAccessToken: string) => boolean;
}

type AuthBoundConfig = { authBinding?: RequestAuthBinding };

/** The session generation a request was sent under. */
type SessionBoundConfig = { sessionGenerationAtSend?: number };

/** Axios config carrying a {@link RequestAuthBinding} through the interceptors. */
export function withAuthBinding(
  config: AxiosRequestConfig,
  authBinding: RequestAuthBinding | undefined,
): AxiosRequestConfig {
  return authBinding ? ({ ...config, authBinding } as AxiosRequestConfig) : config;
}

/** A request that stands outside the app's session, see {@link withSessionlessAuth}. */
type SessionlessConfig = { sessionless?: { readonly accessToken: string | null } };

/**
 * Axios config for a request that does not belong to the app's session, such as the appeal
 * session of a suspended account. It carries `accessToken` (or no Authorization at all when
 * null), never the stored token. Its 401 and 403 answers go to the caller only: no refresh, no
 * `onAuthFailure`, no `onAccountNotActive`. Token storage is never read or written for it.
 */
export function withSessionlessAuth(
  config: AxiosRequestConfig,
  accessToken: string | null,
): AxiosRequestConfig {
  return { ...config, sessionless: { accessToken } } as AxiosRequestConfig;
}

/** Methods whose requests carry no body here: a Content-Type on them only costs a CORS preflight. */
const BODYLESS_METHODS = new Set(['get', 'head', 'delete', 'options']);

/** Request headers a browser lets through without a CORS preflight (the safelisted ones). */
const SAFELISTED_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'content-language',
  'content-type',
]);
const SIMPLE_CONTENT_TYPES = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
]);

/** Whether the code runs in a browser page (the native app has no document). */
function runsInBrowser(): boolean {
  return typeof document !== 'undefined';
}

/**
 * Whether a browser would send `config` as a CORS "simple" request: GET, HEAD or POST without a
 * body and with safelisted headers only. Adding `X-Correlation-Id` would make it preflighted.
 */
function isSimpleRequest(config: InternalAxiosRequestConfig): boolean {
  const method = (config.method ?? 'get').toLowerCase();
  if (!['get', 'head', 'post'].includes(method)) return false;
  if (config.data !== undefined && config.data !== null) return false;
  for (const [name, value] of Object.entries(config.headers.toJSON() as Record<string, unknown>)) {
    if (value === undefined || value === null || value === false) continue;
    const header = name.toLowerCase();
    if (!SAFELISTED_REQUEST_HEADERS.has(header)) return false;
    if (header === 'content-type' && !SIMPLE_CONTENT_TYPES.has(String(value).split(';')[0].trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

let refreshHandler: RefreshHandler | null = null;
let refreshPromise: Promise<string | null> | null = null;

/**
 * Wire the auth refresh implementation from the app layer. The handler:
 * - resolves the new access token;
 * - resolves `null` when the session is gone: the refresh endpoint answered 401, no refresh
 *   token is held, or a sign-out won the race;
 * - rejects when the refresh could not complete (offline, timeout, 5xx, 429). The refresh token
 *   may still be valid, so the session is kept: the 401'd call fails with that error, no
 *   `onAuthFailure`, and the next call refreshes again.
 */
export function setRefreshHandler(handler: RefreshHandler | null): void {
  refreshHandler = handler;
}

/**
 * Single-flight refresh coordinator shared by every caller — the 401 response
 * interceptor, AuthBootstrap (post-reload session restore), and any manual
 * refresh. While one POST /auth/refresh-token is in flight, all callers await
 * the same promise, so the rotated HttpOnly refresh cookie is presented to the
 * backend exactly once. Without this, two callers (e.g. React StrictMode's
 * double-invoked bootstrap effect, two tabs, or a bootstrap racing a 401) would
 * each replay the same cookie and the backend's reuse detection would revoke the
 * whole token family. Resolves the new access token, or `null` when refresh is
 * unavailable/failed. The in-flight promise is always cleared once settled so a
 * later refresh starts a fresh request.
 *
 * Scope: per-tab (per module instance). Cross-tab session-clear is coordinated
 * separately at the app layer via BroadcastChannel; access/refresh tokens are
 * never shared through storage.
 */
export function refreshSession(): Promise<string | null> {
  if (!refreshHandler) {
    return Promise.resolve(null);
  }
  refreshPromise ??= refreshHandler().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

/** Diagnostics/tests: whether a shared refresh is currently in flight. */
export function isRefreshInFlight(): boolean {
  return refreshPromise !== null;
}

/**
 * 401s from these endpoints must never trigger a silent refresh: login/register
 * 401 means bad credentials, and refresh-token/logout 401 means the refresh
 * token itself is invalid (retrying would loop — or deadlock on the shared
 * in-flight refresh promise).
 *
 * Paths match exactly (query and fragment aside): `/auth/logout-all` is not
 * `/auth/logout`. It is authorized by the access token, so its 401 refreshes and
 * retries like any other protected call.
 */
const REFRESH_EXEMPT_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh-token',
  '/auth/logout',
  // The CSRF token read is public at the gateway; a 401 from it must not wait on the refresh promise.
  '/auth/csrf',
  // A password check like login, for an account that has no session to refresh.
  '/auth/appeal-session',
]);

function isRefreshExempt(url: string | undefined): boolean {
  return Boolean(url && REFRESH_EXEMPT_PATHS.has(url.split(/[?#]/, 1)[0]));
}

/**
 * A 401 `INVALID_CREDENTIALS` never triggers a silent refresh, on any path.
 * auth-service answers a failed password check on account deletion with it,
 * and an attempt the login throttle refused gets the same answer. A wrong
 * current password on change-password is a 400 `CURRENT_PASSWORD_INCORRECT`
 * and never comes here; an auth-service older than that answer still sends
 * this 401 for it. On these protected routes the gateway has already accepted
 * the access token, so a refresh cannot help, and a resend would check the
 * same password again and count it twice on the throttle budget it shares
 * with login. The gateway rejects a missing, invalid, expired or revoked
 * access token with other codes (`MISSING_TOKEN`, `INVALID_TOKEN`,
 * `TOKEN_REVOKED`), which still refresh and retry once.
 */
function isFailedPasswordCheck(error: { readonly code: string }): boolean {
  return error.code === 'INVALID_CREDENTIALS';
}

export function createApiClient(options: ApiClientOptions): AxiosInstance {
  const { tokenStorage, onAuthFailure, onAccountNotActive, defaultHeaders, sessionGeneration } =
    options;
  const { baseURL } = options;

  /** Whether the session `config` was sent under has ended or been replaced since. */
  const isFromEndedSession = (config: SessionBoundConfig): boolean =>
    sessionGeneration !== undefined && config.sessionGenerationAtSend !== sessionGeneration();

  const client = axios.create({
    baseURL,
    headers: { 'Content-Type': 'application/json', ...defaultHeaders },
    timeout: 30_000,
  });

  client.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    if (sessionGeneration) {
      (config as InternalAxiosRequestConfig & SessionBoundConfig).sessionGenerationAtSend =
        sessionGeneration();
    }

    const { authBinding: binding, sessionless } = config as InternalAxiosRequestConfig &
      AuthBoundConfig &
      SessionlessConfig;
    const token = sessionless
      ? sessionless.accessToken
      : binding
        ? binding.accessToken
        : tokenStorage.getAccessToken();
    if (token) {
      config.headers.set('Authorization', `Bearer ${token}`);
    }

    if (BODYLESS_METHODS.has((config.method ?? 'get').toLowerCase()) && config.data === undefined) {
      config.headers.delete('Content-Type');
    }

    // In a browser, a correlation header on an otherwise simple request (an anonymous read) costs
    // a CORS preflight; the gateway then mints the id and returns it in the error body and the
    // response header. The native app always sends one.
    if (!runsInBrowser() || !isSimpleRequest(config)) {
      config.headers.set(CORRELATION_HEADER, createCorrelationId());
    }

    return config;
  });

  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const original = error.config as InternalAxiosRequestConfig &
        AuthBoundConfig &
        SessionBoundConfig &
        SessionlessConfig & { _retry?: boolean };
      const parkioError = getAxiosParkioError(error);

      if (original?.sessionless) {
        // Not the app's session: the caller alone decides what a 401 or 403 means here.
        throw parkioError;
      }

      if (parkioError instanceof AccountNotActiveError) {
        // A 403 for a request whose session has ended or been replaced since, its refresh call
        // included, is that session's: it never restricts the session the app has now (#801).
        if (!original || !isFromEndedSession(original)) {
          onAccountNotActive?.();
        }
        throw parkioError;
      }

      if (
        error.response?.status === 401 &&
        original &&
        !original._retry &&
        refreshHandler &&
        !isRefreshExempt(original.url) &&
        !isFailedPasswordCheck(parkioError)
      ) {
        if (isFromEndedSession(original)) {
          // The session this request was sent under has already ended or been replaced (#786). A
          // refresh would rotate the current session's token for nothing, and a failed one would
          // end a session the request never belonged to. It fails with its own 401 instead.
          throw parkioError;
        }
        original._retry = true;

        let newToken: string | null = null;
        try {
          // Shared single-flight: concurrent 401s collapse into one refresh.
          newToken = await refreshSession();
        } catch (refreshError) {
          // Only a definite 401 from the refresh endpoint ends the session. Anything else
          // (offline, timeout, 5xx, 429) leaves the refresh token usable: keep the session and
          // fail this call with the refresh's error; the next call refreshes again.
          if (!(refreshError instanceof UnauthorizedError)) {
            throw toSdkError(refreshError);
          }
          newToken = null;
        }

        if (isFromEndedSession(original)) {
          // The session this request was sent under ended or was replaced while the refresh ran, by
          // a sign-in or a sign-out in the app, say. Its payload belongs to that session, so it is
          // never replayed under another one (#777). Nor does a failed refresh end the session the
          // app has now (#786). The request fails with its own 401.
          throw parkioError;
        }

        if (newToken) {
          // Sync storage before retry — the request interceptor always stamps
          // Authorization from tokenStorage and would otherwise use the stale token.
          tokenStorage.setTokens({ accessToken: newToken });
          const binding = original.authBinding;
          if (binding) {
            // The refreshed session may belong to another identity (e.g. another
            // tab signed in): never replay this payload unless the caller confirms.
            if (!binding.allowRetry?.(newToken)) {
              throw parkioError;
            }
            original.authBinding = { ...binding, accessToken: newToken };
          }
          return client(original);
        }

        // The session is gone (the refresh endpoint answered 401, or there is no refresh
        // token). Refresh tokens are rotated and reuse-revoked server-side, so it cannot be
        // recovered: hard logout.
        onAuthFailure?.();
        throw new UnauthorizedError({
          code: 'INVALID_TOKEN',
          message: 'Session expired. Please sign in again.',
          traceId: '',
          timestamp: new Date().toISOString(),
        });
      }

      throw parkioError;
    },
  );

  return client;
}
