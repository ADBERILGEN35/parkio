export {
  createApiClient,
  setRefreshHandler,
  refreshSession,
  isRefreshInFlight,
  type ApiClientOptions,
} from './client';
export { createAuthApi, type AuthApi } from './auth';
export { createAccountApi, type AccountApi } from './account';
export { createAppealApi, type AppealApi } from './appeal';
export { createPasswordResetApi, type PasswordResetApi } from './password-reset';
export { createPublicExploreApi, type PublicExploreApi } from './public-explore';
export { createPublicGeocodingApi, type PublicGeocodingApi } from './public-geocoding';
export { createUsersApi, type UsersApi } from './users';
export {
  createParkingApi,
  MY_SPOTS_MAX_LIMIT,
  ROADSIDE_PUBLISHED_HEADER,
  type MySpotsOptions,
  type ParkingApi,
} from './parking';
export {
  createMediaApi,
  type MediaAccessUrlOptions,
  type MediaApi,
  type MediaFilePart,
  type UploadMediaOptions,
} from './media';
// The photo link answers' effective copy; defined with the answer types.
export { effectiveMediaVariant, MEDIA_VARIANTS, type MediaVariant } from '@parkio/types';
export { createNotificationsApi, type NotificationListOptions, type NotificationsApi } from './notifications';
export {
  NOTIFICATIONS_PAGE_LIMIT,
  NOTIFICATIONS_PAGE_SIZE,
  joinNotificationPages,
  keepNotificationsRead,
  nextNotificationCursor,
  replaceNotification,
  type NotificationCursor,
} from './notification-pages';
export { createGamificationApi, type GamificationApi } from './gamification';
export { createModerationApi, type ModerationApi } from './moderation';
export { createAnalyticsApi, type AnalyticsApi } from './analytics';
export { createAdminApi, type AdminApi } from './admin';
export { createGeocodingApi, type GeocodingApi } from './geocoding';
export { createPlacesApi, type PlacesApi } from './places';
export {
  createWaitlistApi,
  isWaitlistRole,
  WAITLIST_ROLES,
  WAITLIST_SOURCE,
  type WaitlistApi,
  type WaitlistPayload,
  type WaitlistResult,
  type WaitlistRole,
} from './waitlist';
export {
  createIdempotencyKey,
  IDEMPOTENCY_HEADER,
} from './idempotency';
export {
  CORRELATION_HEADER,
  createCorrelationId,
  createRequestId,
  type CorrelationId,
  type RequestId,
} from './correlation';
export type {
  SdkOperationContext,
  TelemetryAttributes,
  TelemetryAttributeValue,
} from './core-contracts';
export type {
  LoggerPort,
  MetricsPort,
  ObservabilityPorts,
  SdkCounterMeasurement,
  SdkDurationMeasurement,
  SdkLogEntry,
  SdkLogLevel,
  SdkSpanOptions,
  SdkSpanStatus,
  TracerPort,
  TraceSpanPort,
} from './observability';
export {
  MemoryTokenStorage,
  type TokenStorage,
  type StoredTokens,
} from './token-storage';
export {
  ParkioApiError,
  ParkioSdkError,
  AccountNotActiveError,
  AccountNotVerifiedError,
  ForbiddenError,
  RateLimitError,
  UserStatusUnavailableError,
  UnauthorizedError,
  ValidationError,
  NotFoundError,
  ConflictError,
  ServerError,
  NetworkError,
  TimeoutError,
  CancellationError,
  ContractValidationError,
  UnknownSdkError,
  SDK_ERROR_KINDS,
  SERIALIZED_PARKIO_ERROR_VERSION,
  parseApiError,
  parseRetryAfterSeconds,
  RETRY_AFTER_MAX_SECONDS,
  toParkioError,
  toSdkError,
  classifySdkError,
  serializeParkioError,
  deserializeParkioError,
  isParkioSdkError,
  isParkioApiError,
  getAxiosParkioError,
  type ApiErrorMappingOptions,
  type ParkioApiErrorOptions,
  type SdkErrorContext,
  type SdkErrorOptions,
  type SdkErrorClassification,
  type SdkErrorKind,
  type SerializedParkioError,
  type SerializedParkioErrorName,
  type TimeoutErrorOptions,
} from './errors';
