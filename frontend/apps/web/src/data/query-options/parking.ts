import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query';
import type {
  MunicipalFacilityNearbyParams,
  NearbySearchParams,
  ParkingSessionHistoryResponse,
  RoadsideSegmentNearbyParams,
} from '@parkio/types';
import { MY_SPOTS_MAX_LIMIT, ParkioApiError, isParkioApiError } from '@parkio/api-client';
import type { ParkioSdk } from '@/app/sdk';
import { rememberRoadsidePublished, roadsidePublication } from '@/lib/roadsideInventory';
import { parkingKeys, type NearbyParkingFilters } from '../keys';

/** Default page size for ParkingSession history (backend allows 1–100). */
export const PARKING_SESSION_HISTORY_PAGE_SIZE = 20;

/**
 * Nearby discovery polls while the page is visible, as mobile does (#669): community
 * spots die in minutes and municipal occupancy goes stale in 15. TanStack Query pauses
 * the interval in a hidden tab, and refetchOnWindowFocus catches up on return.
 */
export const DISCOVERY_REFETCH_INTERVAL_MS = 30_000;

/**
 * Polled while visible: a spot in review is decided, published and expires within minutes.
 * The list is bounded at the most the server allows (newest first); an older server ignores it.
 */
export function mySpotsQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.mySpots(),
    queryFn: ({ signal }) => sdk.parkingApi.getMySpots({ signal, limit: MY_SPOTS_MAX_LIMIT }),
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/**
 * Whether the viewer shared this spot, from the owner-only single read: a 404 means it is
 * someone else's. The my-spots list is capped, so it cannot answer this for every owner. Only for a
 * spot whose own answer does not say (`viewerOwnsSpot`); an empty id asks nothing.
 */
export function ownSpotQueryOptions(sdk: ParkioSdk, spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.ownSpot(spotId),
    queryFn: async ({ signal }) => {
      try {
        await sdk.parkingApi.getMySpot(spotId, { signal });
        return true;
      } catch (error) {
        if (isParkioApiError(error) && error.status === 404) return false;
        throw error;
      }
    },
    enabled: spotId !== '',
    // A failed read falls back to the non-owner forms at once; the server still refuses owners.
    retry: false,
  });
}

export function nearbySpotsQueryOptions(sdk: ParkioSdk, filters: NearbyParkingFilters) {
  return queryOptions({
    queryKey: parkingKeys.nearby(filters),
    queryFn: ({ signal }) =>
      sdk.parkingApi.getNearbySpots(filters as NearbySearchParams, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/**
 * Municipal facility nearby — separate query key from community spots. Each answer also says whether
 * roadside rows are published. When that turns to "yes", a remembered "not published" is out of date:
 * it is dropped, and the roadside rows on screen are asked for again. Only on that change, so a server
 * that says "yes" and still answers 404 is not asked again with every poll.
 */
export function nearbyMunicipalFacilitiesQueryOptions(
  sdk: ParkioSdk,
  filters: MunicipalFacilityNearbyParams,
) {
  return queryOptions({
    queryKey: parkingKeys.municipalNearby(filters),
    queryFn: async ({ client, signal }) => {
      const answer = await sdk.parkingApi.getNearbyMunicipalFacilitiesWithRoadsideFlag(filters, signal);
      const publishedNow = answer.roadsidePublished === true && roadsidePublication() !== true;
      if (publishedNow) forgetRoadsideUnavailable();
      rememberRoadsidePublished(answer.roadsidePublished);
      if (publishedNow) void client.invalidateQueries({ queryKey: parkingKeys.roadsideNearbyRoot() });
      return answer.facilities;
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

export function isNotFound(error: unknown): boolean {
  return isParkioApiError(error) && error.status === 404;
}

/**
 * İZELMAN roadside nearby — separate inventory; cap radius at API max 5000 m. The server answers
 * 404 while roadside publication is off: that answer is final, so it is not fetched again on
 * focus, reconnect or remount (4xx answers are not retried anyway). Every pan is a new key, so the
 * answer is also remembered across keys for a while instead of asking again for each viewport,
 * and in the tab's session storage, so a full page load in that time does not ask again either.
 */
const ROADSIDE_UNAVAILABLE_MS = 10 * 60_000;
const ROADSIDE_UNAVAILABLE_KEY = 'parkio.roadsideUnavailableUntil';
let roadsideUnavailable: { error: unknown; until: number } | null = null;

/** The time stored by an earlier page of this tab, if it is still ahead and plausible. */
function storedRoadsideUnavailableUntil(now: number): number | null {
  try {
    const until = Number(sessionStorage.getItem(ROADSIDE_UNAVAILABLE_KEY));
    return until > now && until <= now + ROADSIDE_UNAVAILABLE_MS ? until : null;
  } catch {
    return null; // Storage blocked: ask the server as before.
  }
}

function rememberRoadsideUnavailable(error: unknown) {
  roadsideUnavailable = { error, until: Date.now() + ROADSIDE_UNAVAILABLE_MS };
  try {
    sessionStorage.setItem(ROADSIDE_UNAVAILABLE_KEY, String(roadsideUnavailable.until));
  } catch {
    // Storage blocked or full: this page still remembers it.
  }
}

function forgetRoadsideUnavailable() {
  roadsideUnavailable = null;
  try {
    sessionStorage.removeItem(ROADSIDE_UNAVAILABLE_KEY);
  } catch {
    // Storage blocked: nothing was stored.
  }
}

export function nearbyRoadsideSegmentsQueryOptions(
  sdk: ParkioSdk,
  filters: RoadsideSegmentNearbyParams,
) {
  const unlessNotFound = (query: { state: { error: unknown } }) => !isNotFound(query.state.error);
  return queryOptions({
    queryKey: parkingKeys.roadsideNearby(filters),
    queryFn: async ({ signal }) => {
      const now = Date.now();
      if (roadsideUnavailable && now < roadsideUnavailable.until) throw roadsideUnavailable.error;
      const storedUntil = storedRoadsideUnavailableUntil(now);
      if (storedUntil !== null) {
        const error = new ParkioApiError(404, {
          code: 'NOT_FOUND',
          message: 'Roadside parking is not published',
          traceId: '',
          timestamp: new Date(now).toISOString(),
        });
        roadsideUnavailable = { error, until: storedUntil };
        throw error;
      }
      try {
        return await sdk.parkingApi.getNearbyRoadsideSegments(filters, signal);
      } catch (error) {
        if (isNotFound(error)) rememberRoadsideUnavailable(error);
        throw error;
      }
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchOnWindowFocus: unlessNotFound,
    refetchOnReconnect: unlessNotFound,
    refetchOnMount: unlessNotFound,
  });
}

export function municipalFacilityDetailQueryOptions(sdk: ParkioSdk, facilityId: string) {
  return queryOptions({
    queryKey: parkingKeys.municipalFacility(facilityId),
    queryFn: ({ signal }) => sdk.parkingApi.getMunicipalFacility(facilityId, { signal }),
  });
}

/**
 * Polled like the map list, so an open detail page sees expiry and other drivers' actions.
 * A spot that answered 404 is gone for this user; polling it again only repeats that.
 */
export function spotDetailQueryOptions(sdk: ParkioSdk, spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.spot(spotId),
    queryFn: ({ signal }) => sdk.parkingApi.getSpot(spotId, { signal }),
    // Nothing more happens on a spot that is gone, or that the viewer took (`parkingSessionId`).
    refetchInterval: (query) =>
      (isParkioApiError(query.state.error) && query.state.error.status === 404) || query.state.data?.parkingSessionId
        ? false
        : DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/**
 * Active ParkingSession for the authenticated user.
 * SDK maps HTTP 204 to `null` (normal empty state — not an error).
 * Callers must gate with authentication (`enabled: isAuthenticated`) — this
 * factory alone does not refuse anonymous requests.
 */
export function activeParkingSessionQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.activeSession(),
    queryFn: ({ signal }) => sdk.parkingApi.getActiveParkingSession(signal),
  });
}

/**
 * Effective confirm / reminder / auto-complete windows from parking-service.
 * Long staleTime — config is env-driven and changes only on redeploy.
 */
export function parkingSessionLifecycleConfigQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.sessionLifecycleConfig(),
    queryFn: ({ signal }) => sdk.parkingApi.getParkingSessionLifecycleConfig(signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * Cursor-paginated terminal ParkingSession history.
 * Backend order: startedAt DESC, id DESC. ACTIVE rows are not part of the
 * contract; callers still filter defensively before exposing delete actions.
 * Callers must gate with authentication — this factory alone does not refuse
 * anonymous requests.
 */
export function parkingSessionHistoryInfiniteQueryOptions(
  sdk: ParkioSdk,
  size: number = PARKING_SESSION_HISTORY_PAGE_SIZE,
) {
  return infiniteQueryOptions({
    queryKey: parkingKeys.sessionHistory(size),
    queryFn: ({ pageParam, signal }): Promise<ParkingSessionHistoryResponse> =>
      sdk.parkingApi.getParkingSessionHistory(
        pageParam ? { size, cursor: pageParam } : { size },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/** Margin before a signed photo link's `expiresAt` at which a new link is asked for. */
const SPOT_MEDIA_URL_EXPIRY_MARGIN_MS = 30_000;
/** Used when the answer carries no usable `expiresAt`; media-service signs links for 5 minutes. */
export const SPOT_MEDIA_URL_FALLBACK_STALE_MS = 4 * 60_000;

/**
 * How long a signed photo link may be reused: until shortly before it expires, and never longer
 * than the fallback. `expiresAt` is compared with the device clock, so a clock that runs slow
 * would otherwise keep an expired link in use.
 */
export function spotMediaUrlStaleTime(expiresAt: string | undefined, now: number = Date.now()): number {
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (!Number.isFinite(expiresAtMs)) return SPOT_MEDIA_URL_FALLBACK_STALE_MS;
  return Math.min(
    SPOT_MEDIA_URL_FALLBACK_STALE_MS,
    Math.max(0, expiresAtMs - SPOT_MEDIA_URL_EXPIRY_MARGIN_MS - now),
  );
}

/**
 * A new signed link changes the image URL and downloads the photo again, so the link is reused
 * while it is valid (a tab switch does not fetch one) and replaced shortly before it expires.
 * The page also asks for a new one once when the image fails to load.
 */
export function spotMediaAccessUrlQueryOptions(sdk: ParkioSdk, spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.spotMediaAccessUrl(spotId),
    queryFn: ({ signal }) => sdk.parkingApi.getSpotMediaAccessUrl(spotId, { signal }),
    staleTime: (query) => spotMediaUrlStaleTime(query.state.data?.expiresAt),
    gcTime: SPOT_MEDIA_URL_FALLBACK_STALE_MS,
  });
}
