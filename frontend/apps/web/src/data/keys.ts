import type {
  MunicipalFacilityNearbyParams,
  NearbySearchParams,
  RoadsideSegmentNearbyParams,
} from '@parkio/types';

/**
 * Canonical React Query key factories for Web server state (WP-04).
 * Domain hierarchy is stable and serializable; filters are normalized so
 * equivalent requests share one cache identity.
 */

export const meKeys = {
  all: ['me'] as const,
  profile: () => [...meKeys.all, 'profile'] as const,
  stats: () => [...meKeys.all, 'stats'] as const,
  vehicle: () => [...meKeys.all, 'vehicle'] as const,
  preferences: () => [...meKeys.all, 'preferences'] as const,
  /** Locale bootstrap reads preferences without sharing the profile form cache entry. */
  preferencesLocaleBootstrap: () => [...meKeys.preferences(), 'locale-bootstrap'] as const,
  smartReturn: () => [...meKeys.all, 'smart-return'] as const,
  accountDeletion: () => [...meKeys.all, 'account-deletion'] as const,
};

export type NearbyParkingFilters = NearbySearchParams;

/** Stable nearby-filter identity: omit undefined optionals; keep numeric order fixed. */
export function normalizeNearbyFilters(filters: NearbyParkingFilters) {
  return {
    lat: filters.lat,
    lng: filters.lng,
    ...(filters.radius !== undefined ? { radius: filters.radius } : {}),
    ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
  } as const;
}

/**
 * Municipal nearby identity always keys on canonical {@code radiusMeters}
 * (never the legacy community {@code radius} alias alone).
 */
export function normalizeMunicipalNearbyFilters(filters: MunicipalFacilityNearbyParams) {
  const radiusMeters = filters.radiusMeters ?? filters.radius;
  return {
    lat: filters.lat,
    lng: filters.lng,
    ...(radiusMeters !== undefined ? { radiusMeters } : {}),
    ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
  } as const;
}

export function normalizeRoadsideNearbyFilters(filters: RoadsideSegmentNearbyParams) {
  return {
    lat: filters.lat,
    lng: filters.lng,
    ...(filters.radiusMeters !== undefined ? { radiusMeters: filters.radiusMeters } : {}),
    ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
  } as const;
}

export const parkingKeys = {
  all: ['parking'] as const,
  nearby: (filters: NearbyParkingFilters) =>
    [...parkingKeys.all, 'nearby', normalizeNearbyFilters(filters)] as const,
  nearbyRoot: () => [...parkingKeys.all, 'nearby'] as const,
  /** Municipal facilities nearby — separate cache tree from community spots. */
  municipalNearby: (filters: MunicipalFacilityNearbyParams) =>
    [...parkingKeys.all, 'municipal-nearby', normalizeMunicipalNearbyFilters(filters)] as const,
  municipalNearbyRoot: () => [...parkingKeys.all, 'municipal-nearby'] as const,
  roadsideNearby: (filters: RoadsideSegmentNearbyParams) =>
    [...parkingKeys.all, 'roadside-nearby', normalizeRoadsideNearbyFilters(filters)] as const,
  roadsideNearbyRoot: () => [...parkingKeys.all, 'roadside-nearby'] as const,
  municipalFacility: (facilityId: string) =>
    [...parkingKeys.all, 'municipal-facility', facilityId] as const,
  mySpots: () => [...parkingKeys.all, 'my-spots'] as const,
  /** Whether the viewer owns one spot (`/parking/my-spots/{id}`): independent of the capped list. */
  ownSpot: (spotId: string) => [...parkingKeys.mySpots(), 'spot', spotId] as const,
  spot: (spotId: string) => [...parkingKeys.all, 'spot', spotId] as const,
  /** Prefix covering spot detail + nested media-access-url. */
  spotRoot: () => [...parkingKeys.all, 'spot'] as const,
  spotMediaAccessUrl: (spotId: string) =>
    [...parkingKeys.spot(spotId), 'media-access-url'] as const,
  /** User-scoped ParkingSession hierarchy (precise coordinates — cleared on logout). */
  sessionsRoot: () => [...parkingKeys.all, 'sessions'] as const,
  activeSession: () => [...parkingKeys.sessionsRoot(), 'active'] as const,
  /** Effective stale-lifecycle thresholds from parking-service (not user-private coords). */
  sessionLifecycleConfig: () => [...parkingKeys.sessionsRoot(), 'lifecycle-config'] as const,
  /**
   * Cursor-paginated terminal history. Scoped under sessionsRoot so logout / user
   * switch clears it together with active-session data.
   */
  sessionHistory: (size: number) =>
    [...parkingKeys.sessionsRoot(), 'history', { size }] as const,
  sessionHistoryRoot: () => [...parkingKeys.sessionsRoot(), 'history'] as const,
};

export const notificationsKeys = {
  all: ['notifications'] as const,
  /** The nav badge's count. Under `all`, so invalidating or clearing notifications covers it too. */
  unreadCount: () => [...notificationsKeys.all, 'unread-count'] as const,
};

export const reportsKeys = {
  all: ['reports'] as const,
  casesAboutMe: () => [...reportsKeys.all, 'cases-about-me'] as const,
};

export const gamificationKeys = {
  points: () => ['points'] as const,
  level: () => ['level'] as const,
  levels: () => ['levels'] as const,
  progress: () => ['progress'] as const,
  accessPolicy: () => ['access-policy'] as const,
  leaderboard: (limit?: number) =>
    limit === undefined
      ? (['leaderboard'] as const)
      : (['leaderboard', limit] as const),
};

export const moderationKeys = {
  all: ['moderation'] as const,
  cases: (statusFilter: string) => [...moderationKeys.all, 'cases', statusFilter] as const,
  casesRoot: () => [...moderationKeys.all, 'cases'] as const,
  caseDetail: (caseId: string) => [...moderationKeys.all, 'case', caseId] as const,
  appeals: (statusFilter: string) => [...moderationKeys.appealsRoot(), statusFilter] as const,
  appealsRoot: () => [...moderationKeys.all, 'appeals'] as const,
  /**
   * Spots waiting for a review decision (#808). Served by parking-service, but a moderator
   * surface: under `all`, so logout clears it with the rest of moderation.
   */
  spotReviewQueue: () => [...moderationKeys.all, 'spot-review-queue'] as const,
  /** The reports behind a case (staff read). */
  caseReports: (caseId: string) => [...moderationKeys.all, 'case-reports', caseId] as const,
  /** The steps between a case about a spot and the cases about its sharer (admin read). */
  sharerCasesRoot: () => [...moderationKeys.all, 'sharer-cases'] as const,
  sharerCases: (caseId: string) => [...moderationKeys.sharerCasesRoot(), caseId] as const,
  /** Reports that opened no case (staff read), by page. */
  reportsWithoutCase: (page: number) =>
    [...moderationKeys.all, 'reports-without-case', page] as const,
};

export const analyticsKeys = {
  all: ['analytics'] as const,
  overview: () => [...analyticsKeys.all, 'overview'] as const,
  daily: (from: string, to: string) => [...analyticsKeys.all, 'daily', from, to] as const,
  pointsRefunds: (from: string, to: string) =>
    [...analyticsKeys.all, 'points-refunds', from, to] as const,
  parking: () => [...analyticsKeys.all, 'parking'] as const,
  metrics: () => [...analyticsKeys.all, 'metrics'] as const,
  user: (userId: string) => [...analyticsKeys.all, 'user', userId] as const,
};

/** User-scoped places hierarchy — clear on logout / user switch with session caches. */
export const placesKeys = {
  all: ['places'] as const,
  savedRoot: () => [...placesKeys.all, 'saved'] as const,
  saved: () => [...placesKeys.savedRoot(), 'list'] as const,
  favouritesRoot: () => [...placesKeys.all, 'favourites'] as const,
  favouriteDestinations: () => [...placesKeys.favouritesRoot(), 'destinations'] as const,
  favouriteParking: () => [...placesKeys.favouritesRoot(), 'parking'] as const,
  favouriteParkingStatus: (targetId: string) =>
    [...placesKeys.favouriteParking(), 'status', targetId] as const,
  recentsRoot: () => [...placesKeys.all, 'recents'] as const,
  recentDestinations: () => [...placesKeys.recentsRoot(), 'destinations'] as const,
  recentParking: () => [...placesKeys.recentsRoot(), 'parking'] as const,
};

/** Destination-scoped parking recommendations (WP-SPA-05/06/08). */
export type RecommendationFilters = {
  destKey: string;
  radiusMeters: number;
  limit: number;
  includeCommunity: boolean;
  includeMunicipal: boolean;
};

export function normalizeRecommendationFilters(filters: RecommendationFilters) {
  return {
    destKey: filters.destKey,
    radiusMeters: filters.radiusMeters,
    limit: filters.limit,
    includeCommunity: filters.includeCommunity,
    includeMunicipal: filters.includeMunicipal,
  } as const;
}

export const recommendationKeys = {
  all: ['parking', 'recommendations'] as const,
  list: (filters: RecommendationFilters) =>
    [...recommendationKeys.all, 'list', normalizeRecommendationFilters(filters)] as const,
};

export const adminKeys = {
  all: ['admin'] as const,
  dashboard: () => [...adminKeys.all, 'dashboard'] as const,
  security: () => [...adminKeys.all, 'security'] as const,
  users: (q: string, status: string, page: number) =>
    [...adminKeys.all, 'users', q, status, page] as const,
  userDetail: (id: string) => [...adminKeys.all, 'users', id] as const,
  audit: (page: number, result: string, correlationId: string) =>
    [...adminKeys.all, 'audit', page, result, correlationId] as const,
  waitlistRoot: () => [...adminKeys.all, 'waitlist'] as const,
  waitlistSummary: () => [...adminKeys.waitlistRoot(), 'summary'] as const,
  waitlist: (status: string, createdFrom: string, createdTo: string, page: number) =>
    [...adminKeys.waitlistRoot(), status, createdFrom, createdTo, page] as const,
};
