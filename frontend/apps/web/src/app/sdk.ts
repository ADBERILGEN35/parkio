import {
  type AccountApi,
  type AdminApi,
  type AnalyticsApi,
  type ApiClientOptions,
  type AppealApi,
  type AuthApi,
  type GamificationApi,
  type GeocodingApi,
  type MediaApi,
  type ModerationApi,
  type NotificationsApi,
  type ParkingApi,
  type PasswordResetApi,
  type PlacesApi,
  type PublicExploreApi,
  type PublicGeocodingApi,
  type UsersApi,
  type WaitlistApi,
  createAccountApi,
  createApiClient,
  createAuthApi,
  createGamificationApi,
  createGeocodingApi,
  createMediaApi,
  createNotificationsApi,
  createParkingApi,
  createPasswordResetApi,
  createPlacesApi,
  createPublicExploreApi,
  createPublicGeocodingApi,
  createUsersApi,
  createWaitlistApi,
} from '@parkio/api-client';
import { importAgain } from '@/lib/importAgain';
import { loadedOnFirstCall } from './loadedOnFirstCall';
import { offerReloadWhenGone } from './onDemandFile';

/**
 * The clients that load on their first call (WX-28): the staff clients (moderation, admin and
 * analytics) and the suspended account's appeal client. Most people never use them, so their code
 * stays out of the start-up files; the build refuses a start-up file with any of it
 * (NEVER_AT_START_UP in vite-plugins/bootAssets.ts). Moderation also carries a member's own report
 * and appeal calls; those load it on their first use too.
 *
 * Each such client is an object with the client's methods that loads the client on the first call
 * and then hands every call on ({@link loadedOnFirstCall}). Every method of these clients answers
 * with a promise, so callers do not change. The method names are listed here; the compiler refuses
 * a list that misses a method of the client or names one it does not have.
 */
export const ON_DEMAND_METHODS = {
  moderationApi: [
    'createReport',
    'getMyReports',
    'getCasesAboutMe',
    'createAppeal',
    'getModerationCases',
    'getModerationCase',
    'assignModerationCase',
    'resolveModerationCase',
    'decideSpotReview',
    'getCaseReports',
    'openSharerCase',
    'getSharerCaseLinks',
    'getReportsWithoutCase',
    'getModerationAppeals',
    'resolveModerationAppeal',
  ],
  adminApi: [
    'getDashboard',
    'listUsers',
    'getUser',
    'suspendUser',
    'reactivateUser',
    'revokeAllSessions',
    'resendVerification',
    'listSessions',
    'revokeSession',
    'changeRole',
    'listAuditEvents',
    'getSecuritySummary',
  ],
  analyticsApi: [
    'getAnalyticsOverview',
    'getDailyAnalytics',
    'getDailyPointsRefunds',
    'getUserAnalytics',
    'getParkingAnalytics',
    'getAnalyticsMetrics',
  ],
  appealApi: ['startAppealSession', 'getCasesAboutMe', 'createAppeal'],
} as const satisfies {
  moderationApi: readonly (keyof ModerationApi)[];
  adminApi: readonly (keyof AdminApi)[];
  analyticsApi: readonly (keyof AnalyticsApi)[];
  appealApi: readonly (keyof AppealApi)[];
};

/** Domain-only SDK surface exposed to Web features. The raw transport stays private here. */
export interface ParkioSdk {
  readonly authApi: AuthApi;
  readonly accountApi: AccountApi;
  /** The reset-link check, sent without the app's session. */
  readonly passwordResetApi: PasswordResetApi;
  /** The suspended account's appeal calls: a short session of their own, never the app's. */
  readonly appealApi: AppealApi;
  readonly usersApi: UsersApi;
  readonly parkingApi: ParkingApi;
  readonly mediaApi: MediaApi;
  readonly notificationsApi: NotificationsApi;
  readonly gamificationApi: GamificationApi;
  readonly moderationApi: ModerationApi;
  readonly analyticsApi: AnalyticsApi;
  readonly adminApi: AdminApi;
  readonly waitlistApi: WaitlistApi;
  readonly geocodingApi: GeocodingApi;
  readonly placesApi: PlacesApi;
  readonly publicExploreApi: PublicExploreApi;
  readonly publicGeocodingApi: PublicGeocodingApi;
}

const importOnDemandClients = () => importAgain(() => import('./sdkOnDemand'));

export function createParkioSdk(options: ApiClientOptions): ParkioSdk {
  const transport = createApiClient(options);

  return Object.freeze({
    authApi: createAuthApi(transport),
    accountApi: createAccountApi(transport),
    passwordResetApi: createPasswordResetApi(transport),
    // The clients that load on first use (ON_DEMAND_METHODS) share a chunk of their own, which
    // passes on their four creators alone. A load that fails is reported, and when the file is gone
    // after a release the page offers the reload (offerReloadWhenGone); the next call asks for the
    // file again, under a new address (importAgain). Nothing may call them during start-up: the
    // build checks only that their code is not in the start-up files, and a call then would load
    // their chunk for every visitor.
    appealApi: loadedOnFirstCall(
      () =>
        offerReloadWhenGone(() =>
          importOnDemandClients().then(({ createAppealApi }) => createAppealApi(transport)),
        ),
      ON_DEMAND_METHODS.appealApi,
    ),
    usersApi: createUsersApi(transport),
    parkingApi: createParkingApi(transport),
    mediaApi: createMediaApi(transport),
    notificationsApi: createNotificationsApi(transport),
    gamificationApi: createGamificationApi(transport),
    moderationApi: loadedOnFirstCall(
      () =>
        offerReloadWhenGone(() =>
          importOnDemandClients().then(({ createModerationApi }) => createModerationApi(transport)),
        ),
      ON_DEMAND_METHODS.moderationApi,
    ),
    analyticsApi: loadedOnFirstCall(
      () =>
        offerReloadWhenGone(() =>
          importOnDemandClients().then(({ createAnalyticsApi }) => createAnalyticsApi(transport)),
        ),
      ON_DEMAND_METHODS.analyticsApi,
    ),
    adminApi: loadedOnFirstCall(
      () =>
        offerReloadWhenGone(() =>
          importOnDemandClients().then(({ createAdminApi }) => createAdminApi(transport)),
        ),
      ON_DEMAND_METHODS.adminApi,
    ),
    waitlistApi: createWaitlistApi(transport),
    geocodingApi: createGeocodingApi(transport),
    placesApi: createPlacesApi(transport),
    publicExploreApi: createPublicExploreApi(transport),
    publicGeocodingApi: createPublicGeocodingApi(transport),
  });
}
