import type { QueryClient } from '@tanstack/react-query';
import {
  analyticsKeys,
  gamificationKeys,
  geocodingKeys,
  meKeys,
  moderationKeys,
  notificationsKeys,
  parkingKeys,
  placesKeys,
  recommendationKeys,
  reportsKeys,
} from './keys';

/**
 * User-scoped query roots. Cleared on logout / user switch.
 *
 * Intentionally NOT cleared (PUBLIC_SAFE_ACROSS_SESSIONS):
 * - publicExploreKeys
 * - publicGeocodingKeys
 * - gamification/levels catalog
 * - registrationKeys
 *
 * Authenticated nearby / spot / media / municipal / geocoding are SESSION_PRIVATE.
 */
export const USER_SESSION_QUERY_ROOTS: readonly (readonly unknown[])[] = [
  meKeys.all,
  gamificationKeys.progress(),
  gamificationKeys.points(),
  gamificationKeys.level(),
  gamificationKeys.accessPolicy(),
  gamificationKeys.leaderboard(),
  notificationsKeys.all,
  reportsKeys.all,
  moderationKeys.all,
  analyticsKeys.all,
  parkingKeys.mySpots(),
  parkingKeys.sessionsRoot(),
  parkingKeys.nearbyRoot(),
  parkingKeys.spotRoot(),
  parkingKeys.municipalRoot(),
  placesKeys.all,
  recommendationKeys.all,
  geocodingKeys.all,
];

/**
 * Cancels in-flight user queries then removes cache entries so a late
 * response cannot repopulate sensitive data after logout or user switch.
 *
 * Both steps run synchronously, in the caller's tick (#673). Cancelling marks
 * each in-flight fetch's result as discarded at once, so nothing needs to wait
 * for it to settle. Removing a microtask later would also remove the queries
 * the next identity's screens start right after the change, cancelling their
 * fetches.
 */
export async function clearUserSessionQueries(queryClient: QueryClient): Promise<void> {
  for (const queryKey of USER_SESSION_QUERY_ROOTS) {
    void queryClient.cancelQueries({ queryKey });
  }
  for (const queryKey of USER_SESSION_QUERY_ROOTS) {
    queryClient.removeQueries({ queryKey });
  }
}
