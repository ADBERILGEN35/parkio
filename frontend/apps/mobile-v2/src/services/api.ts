import { Platform } from 'react-native';
import {
  UnauthorizedError,
  createAccountApi,
  createApiClient,
  createAppealApi,
  createAuthApi,
  createAnalyticsApi,
  createGamificationApi,
  createGeocodingApi,
  createMediaApi,
  createModerationApi,
  createNotificationsApi,
  createParkingApi,
  createPlacesApi,
  createPublicExploreApi,
  createPublicGeocodingApi,
  createUsersApi,
  isParkioApiError,
  setRefreshHandler,
} from '@parkio/api-client';
import { installedAppVersion } from '@/config/appVersion';
import { appConfig } from '@/config/env';
import { clearPendingAuthGateIntent } from '@/features/auth/authGateIntents';
import { useAuthStore } from '@/state/authStore';
import { useClientUpdateStore } from '@/state/clientUpdateStore';
import { configureRankingEvaluationApi } from './rankingEvaluationCorrelation';
import { getSecureStoreGeneration } from './secureStore';
import { tokenStorage } from './tokenStorage';

/**
 * The session epoch at which the last refresh that came back empty left the current session
 * alone, because it had started under an earlier session that has ended since (#795). A request
 * of the current session that waited on that refresh then gets the api client's onAuthFailure,
 * which must not sign this session out. The ended session's own requests get none: they fail with
 * their own 401 (#786). Like web's `preservedRefreshEpoch`, but set by each refresh's outcome
 * rather than reset when one starts: a refresh can start before every request of the last one has
 * had its onAuthFailure.
 */
let preservedRefreshEpoch: number | null = null;

/** The installed app as a request names it, such as `android/1.4.2+17` (ARCHITECTURE.md). */
function clientVersion(): string {
  const { version, build } = installedAppVersion();
  return `${Platform.OS}/${version ?? 'unknown'}${build ? `+${build}` : ''}`;
}

/**
 * Single api-client instance for the whole app — the shared `@parkio/api-client`
 * is reused verbatim; only the platform seams are injected (keystore-backed
 * token storage + auth-failure / suspended callbacks).
 */
export const apiClient = createApiClient({
  baseURL: appConfig.apiBaseUrl,
  tokenStorage,
  // `X-Parkio-Client` switches the backend to the native body-based refresh-token transport
  // instead of the browser HttpOnly cookie. The version lets the server tell installed apps apart.
  defaultHeaders: { 'X-Parkio-Client': 'mobile', 'X-Parkio-Client-Version': clientVersion() },
  onAuthFailure: () => {
    if (
      preservedRefreshEpoch !== null &&
      useAuthStore.getState().sessionEpoch >= preservedRefreshEpoch
    ) {
      // The refresh this request waited on was an earlier session's (#795): this one stays.
      return;
    }
    // A refresh refused with USER_NOT_ACTIVE has already suspended the session (onAccountNotActive).
    // Keep the suspended wall, and the tokens its sign-out revokes, instead of a silent sign-out.
    if (useAuthStore.getState().status === 'suspended') {
      return;
    }
    tokenStorage.clearTokens();
    useAuthStore.getState().clearSession('expired');
    clearPendingAuthGateIntent();
  },
  onAccountNotActive: () => useAuthStore.getState().markSuspended(),
  // A 401 acts only on the session its request was sent under: it is never refreshed for, or
  // replayed under, another one, such as another account's after a sign-out and a sign-in (#786).
  // Nor does a 403 for an account that is not active suspend another one (#801).
  sessionGeneration: () => useAuthStore.getState().sessionGeneration,
});

// This version is too old for the server: the root layout then shows only the page that asks for
// the update (docs/operations/mobile-release-policy.md). The session stays. A 426 without the code
// comes from a proxy on the way and means something else.
apiClient.interceptors.response.use(undefined, (error: unknown) => {
  if (isParkioApiError(error) && error.status === 426 && error.code === 'CLIENT_UPDATE_REQUIRED') {
    useClientUpdateStore.getState().setRequired(true);
  }
  throw error;
});

export const authApi = createAuthApi(apiClient);
export const accountApi = createAccountApi(apiClient);
export const usersApi = createUsersApi(apiClient);
export const parkingApi = createParkingApi(apiClient);
configureRankingEvaluationApi(parkingApi);
export const mediaApi = createMediaApi(apiClient);
export const notificationsApi = createNotificationsApi(apiClient);
export const gamificationApi = createGamificationApi(apiClient);
export const geocodingApi = createGeocodingApi(apiClient);
export const placesApi = createPlacesApi(apiClient);
export const moderationApi = createModerationApi(apiClient);
/**
 * The suspended account's appeal session (C1): its calls carry only the token they are given, so
 * they never use, refresh or end the app's own session. The token is kept only in the suspended
 * screen's state (features/moderation/appeal/appealSession), never in storage or the query client.
 */
export const appealApi = createAppealApi(apiClient);
export const analyticsApi = createAnalyticsApi(apiClient);
/** Anonymous public Explore — no auth required; never fuse with private municipal nearby. */
export const publicExploreApi = createPublicExploreApi(apiClient);
/** Anonymous public destination search — never fuse with private /geocoding/search. */
export const publicGeocodingApi = createPublicGeocodingApi(apiClient);

/**
 * A refresh's outcome when it started under a session that has ended since, by a sign-out and
 * perhaps another sign-in meanwhile (#795). Its answer belongs to that session, so it never signs
 * the current one out, and neither does the onAuthFailure of a current-session request that
 * waited on it. One branch still clears: when the ended session's rotated tokens were stored
 * before the epoch was seen to move, it removes them again (`clearDurable`) and drops a pending
 * auth-gate intent. A sign-out and a sign-in cannot reach that branch: the sign-out moves the
 * secure-store generation first, so the store fails before it.
 */
const FOR_ENDED_SESSION = Symbol('refresh for an ended session');

/**
 * Single-flight refresh implementation. Concurrent 401s collapse into one
 * `POST /auth/refresh-token` inside the api-client. Rotated tokens are persisted
 * durably BEFORE session adoption. Logout / generation bump wins over a late
 * refresh so a dead session cannot resurrect.
 */
setRefreshHandler(async () => {
  const outcome = await refreshAndAdoptSession();
  if (outcome === FOR_ENDED_SESSION) {
    preservedRefreshEpoch = useAuthStore.getState().sessionEpoch;
    return null;
  }
  // The current session's own refresh: a null ends it through onAuthFailure, as before.
  preservedRefreshEpoch = null;
  return outcome;
});

async function refreshAndAdoptSession(): Promise<string | null | typeof FOR_ENDED_SESSION> {
  const refreshToken = tokenStorage.getRefreshToken();
  if (!refreshToken) {
    return null;
  }
  const epochAtStart = useAuthStore.getState().sessionEpoch;
  const sessionEndedSinceStart = () => useAuthStore.getState().sessionEpoch !== epochAtStart;
  const generationAtStart = getSecureStoreGeneration();
  try {
    const result = await authApi.refresh(refreshToken);
    if (!result.accessToken || !result.refreshToken) {
      if (sessionEndedSinceStart()) {
        // The spent token was an earlier session's, and that session is gone already.
        return FOR_ENDED_SESSION;
      }
      // Definite, not transient: the server has already rotated the token it was sent, so a
      // retry would replay a spent token, trip reuse detection and revoke every session.
      tokenStorage.clearTokens();
      useAuthStore.getState().clearSession('expired');
      clearPendingAuthGateIntent();
      return null;
    }
    // The new refresh token is valid on the server; where it is kept nowhere it is ended, best
    // effort: the sign-out that made this answer late could only send the replaced one (AU-1).
    const newRefreshToken = result.refreshToken;
    const endUnusedToken = () => void authApi.logout(newRefreshToken).catch(() => undefined);
    if (sessionEndedSinceStart()) {
      endUnusedToken();
      return FOR_ENDED_SESSION;
    }
    if (getSecureStoreGeneration() !== generationAtStart) {
      endUnusedToken();
      return null;
    }
    const rotatedSession = {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      userId: result.user.id,
      expectedGeneration: generationAtStart,
    };
    let persisted = await tokenStorage.persistSession(rotatedSession);
    if (!persisted.ok && persisted.error.code === 'storage_unavailable') {
      // The server has already rotated the token: the stored one is spent, so one failed keystore
      // write would otherwise end a valid session. Try once more before giving up.
      persisted = await tokenStorage.persistSession(rotatedSession);
    }
    if (!persisted.ok) {
      // The session ends here, durable record included: the api client calls no onAuthFailure
      // for a request whose session has ended meanwhile (#786), so nothing else clears it.
      tokenStorage.clearTokens();
      endUnusedToken();
      useAuthStore.getState().clearSession('expired');
      clearPendingAuthGateIntent();
      return null;
    }
    if (sessionEndedSinceStart()) {
      endUnusedToken();
      await tokenStorage.clearDurable();
      clearPendingAuthGateIntent();
      return FOR_ENDED_SESSION;
    }
    // The same session, with rotated tokens: its generation stays (#786).
    useAuthStore.getState().setRefreshedSession(result.user);
    return result.accessToken;
  } catch (error) {
    // A definitive 401 means the refresh token is invalid/revoked → drop it so
    // it is never replayed and tripped as reuse. Anything else (offline, DNS,
    // 5xx, 429) is transient: the stored token is still valid server-side and MUST
    // survive, otherwise an offline cold start permanently signs the user out.
    if (error instanceof UnauthorizedError) {
      if (sessionEndedSinceStart()) {
        // The revoked token was an earlier session's: its sign-out revoked it (#795).
        return FOR_ENDED_SESSION;
      }
      tokenStorage.clearTokens();
      useAuthStore.getState().clearSession('expired');
      clearPendingAuthGateIntent();
      return null;
    }
    // Rejecting (not resolving null) tells the api-client the session is kept: it fails the
    // call that needed the refresh without its hard logout, and the next call refreshes again.
    throw error;
  }
}
