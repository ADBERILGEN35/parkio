import {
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
  createAdminApi,
  createAnalyticsApi,
  createApiClient,
  createAppealApi,
  createAuthApi,
  createGamificationApi,
  createGeocodingApi,
  createMediaApi,
  createModerationApi,
  createNotificationsApi,
  createParkingApi,
  createPasswordResetApi,
  createPlacesApi,
  createPublicExploreApi,
  createPublicGeocodingApi,
  createUsersApi,
  createWaitlistApi,
} from '@parkio/api-client';

/** Domain-only SDK surface exposed to Web features. The raw transport stays private here. */
export interface ParkioSdk {
  readonly authApi: AuthApi;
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

export function createParkioSdk(options: ApiClientOptions): ParkioSdk {
  const transport = createApiClient(options);

  return Object.freeze({
    authApi: createAuthApi(transport),
    passwordResetApi: createPasswordResetApi(transport),
    appealApi: createAppealApi(transport),
    usersApi: createUsersApi(transport),
    parkingApi: createParkingApi(transport),
    mediaApi: createMediaApi(transport),
    notificationsApi: createNotificationsApi(transport),
    gamificationApi: createGamificationApi(transport),
    moderationApi: createModerationApi(transport),
    analyticsApi: createAnalyticsApi(transport),
    adminApi: createAdminApi(transport),
    waitlistApi: createWaitlistApi(transport),
    geocodingApi: createGeocodingApi(transport),
    placesApi: createPlacesApi(transport),
    publicExploreApi: createPublicExploreApi(transport),
    publicGeocodingApi: createPublicGeocodingApi(transport),
  });
}
