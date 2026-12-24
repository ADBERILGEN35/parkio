import type {
  CreateSpotRequest,
  MunicipalFacility,
  MunicipalFacilityNearbyParams,
  MunicipalFacilityNearbyResult,
  NearbySearchParams,
  ParkingSessionHistoryParams,
  ParkingSessionHistoryResponse,
  ParkingSessionLifecycleConfig,
  ParkingSessionResponse,
  PublicSpot,
  RankingEvaluationOutcomeRequest,
  RankingEvaluationOutcomeResponse,
  RecommendationRequest,
  RecommendationResponse,
  RoadsideSegment,
  RoadsideSegmentNearbyParams,
  Spot,
  SpotMediaAccessUrl,
  SpotReviewQueueItem,
  StartParkingSessionRequest,
  VerifySpotRequest,
} from '@parkio/types';
import {
  parkingSessionHistoryResponseFallbacks,
  parkingSessionHistoryResponseSchema,
  parkingSessionLifecycleConfigSchema,
  parkingSessionResponseFallbacks,
  parkingSessionResponseSchema,
  rankingEvaluationOutcomeResponseSchema,
  recommendationResponseFallbacks,
  recommendationResponseSchema,
} from '@parkio/validation';
import { wrapLongitude } from './coordinates';
import { headerValue } from './errors';
import { IDEMPOTENCY_HEADER } from './idempotency';
import { mediaVariantParams, type MediaAccessUrlOptions } from './media';
import { withUuidPathId } from './pathId';
import type { ObservabilityPorts } from './observability';
import { discoveryList, parseResponse, parseResponseDetailed } from './response-contract';
import { ValidationError } from './sdk-errors';
import type { RequestOptions } from './request-options';
import type { AxiosInstance } from 'axios';

/** Omit undefined so axios never serializes literal `"undefined"` query values. */
function toDefinedParams(
  params: ParkingSessionHistoryParams,
): Record<string, string | number> | undefined {
  const query: Record<string, string | number> = {};
  if (params.size !== undefined) {
    query.size = params.size;
  }
  if (params.cursor !== undefined) {
    query.cursor = params.cursor;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

/**
 * A search around a place: past this the answer is of little use, and the client's default of
 * 30 s, asked twice, would leave a list loading for a minute.
 */
export const DISCOVERY_TIMEOUT_MS = 10_000;

/** Mirrors parking-service's largest my-spots `limit`. */
export const MY_SPOTS_MAX_LIMIT = 200;

export type MySpotsOptions = RequestOptions & {
  /** Only the newest this many spots (1 to {@link MY_SPOTS_MAX_LIMIT}); left out, all of them. */
  limit?: number;
};

function isMySpotsLimit(limit: number): boolean {
  return Number.isInteger(limit) && limit >= 1 && limit <= MY_SPOTS_MAX_LIMIT;
}

/** Answer header of `GET /parking/facilities/nearby`: `true` exactly when roadside nearby is published. */
export const ROADSIDE_PUBLISHED_HEADER = 'X-Parkio-Roadside-Published';

function roadsidePublished(headers: unknown): boolean | null {
  const value = String(headerValue(headers, ROADSIDE_PUBLISHED_HEADER.toLowerCase()) ?? '').toLowerCase();
  return value === 'true' ? true : value === 'false' ? false : null;
}

export function createParkingApi(client: AxiosInstance, observability?: ObservabilityPorts) {
  const sessionParse = {
    contract: 'parking.parkingSessionResponse',
    fallbacks: parkingSessionResponseFallbacks,
    observability,
  };
  const historyParse = {
    contract: 'parking.parkingSessionHistoryResponse',
    fallbacks: parkingSessionHistoryResponseFallbacks,
    observability,
  };
  const lifecycleParse = { contract: 'parking.parkingSessionLifecycleConfig', observability };
  const outcomeParse = { contract: 'parking.rankingEvaluationOutcomeResponse', observability };
  const municipalNearby = (params: MunicipalFacilityNearbyParams, signal?: AbortSignal) => {
    const radiusMeters = params.radiusMeters ?? params.radius;
    return client.get<unknown>('/parking/facilities/nearby', {
      params: {
        lat: params.lat,
        lng: wrapLongitude(params.lng),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(radiusMeters !== undefined ? { radiusMeters } : {}),
      },
      signal,
      timeout: DISCOVERY_TIMEOUT_MS,
    });
  };

  return {
    getNearbySpots(params: NearbySearchParams, signal?: AbortSignal): Promise<PublicSpot[]> {
      return client
        .get<unknown>('/parking/spots/nearby', {
          params: { ...params, lng: wrapLongitude(params.lng) },
          signal,
          timeout: DISCOVERY_TIMEOUT_MS,
        })
        .then((r) => discoveryList<PublicSpot>(r.data));
    },

    /**
     * Municipal facility nearby discovery (WEB-MUNI-01).
     * Separate inventory from community spots — never fuse responses.
     * Always sends canonical {@code radiusMeters} (maps legacy {@code radius} when needed).
     */
    getNearbyMunicipalFacilities(
      params: MunicipalFacilityNearbyParams,
      signal?: AbortSignal,
    ): Promise<MunicipalFacility[]> {
      return municipalNearby(params, signal).then((r) => discoveryList<MunicipalFacility>(r.data));
    },

    /**
     * The same request and list with its {@link ROADSIDE_PUBLISHED_HEADER}: ask for roadside segments
     * only after an answer said `true`. `null` (an older server, or a header the page may not read)
     * means as before.
     */
    getNearbyMunicipalFacilitiesWithRoadsideFlag(
      params: MunicipalFacilityNearbyParams,
      signal?: AbortSignal,
    ): Promise<MunicipalFacilityNearbyResult> {
      return municipalNearby(params, signal).then((r) => ({
        facilities: discoveryList<MunicipalFacility>(r.data),
        roadsidePublished: roadsidePublished(r.headers),
      }));
    },

    /**
     * İZELMAN roadside nearby discovery — separate inventory from facility nearby.
     * Max radius 5000 m / limit 50 (server-enforced).
     */
    getNearbyRoadsideSegments(
      params: RoadsideSegmentNearbyParams,
      signal?: AbortSignal,
    ): Promise<RoadsideSegment[]> {
      const query: {
        lat: number;
        lng: number;
        limit?: number;
        radiusMeters?: number;
      } = {
        lat: params.lat,
        lng: wrapLongitude(params.lng),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.radiusMeters !== undefined ? { radiusMeters: params.radiusMeters } : {}),
      };
      return client
        .get<unknown>('/parking/roadside/nearby', { params: query, signal, timeout: DISCOVERY_TIMEOUT_MS })
        .then((r) => discoveryList<RoadsideSegment>(r.data));
    },

    /**
     * Destination-scoped parking recommendations (WP-SPA-05 / WP-SPA-06).
     * Distance baseline when ranking disabled; deterministic ranking when enabled.
     */
    recommendParking(
      body: RecommendationRequest,
      options?: RequestOptions,
    ): Promise<RecommendationResponse> {
      return client
        .post<RecommendationResponse>('/parking/recommendations', body, {
          signal: options?.signal,
        })
        .then((r) => {
          const parsed = parseResponseDetailed(recommendationResponseSchema, r.data, {
            contract: 'parking.recommendationResponse',
            fallbacks: recommendationResponseFallbacks,
            observability,
          });
          // Outcomes are recorded by candidate position, which the server reads as its own order;
          // once a candidate is left out, later positions no longer match it, so none is recorded.
          const sentCandidates = (r.data as { candidates?: unknown } | null)?.candidates;
          const candidateDropped =
            Array.isArray(sentCandidates) &&
            sentCandidates.length !== parsed.data.candidates.length;
          return candidateDropped ? { ...parsed.data, evaluationId: null } : parsed.data;
        });
    },

    /**
     * Privacy-safe ranking evaluation outcome (WP-SPA-14B).
     * Correlates evaluationId + candidate ordinal to an explicit user action.
     */
    recordRankingEvaluationOutcome(
      body: RankingEvaluationOutcomeRequest,
      options?: RequestOptions,
    ): Promise<RankingEvaluationOutcomeResponse> {
      return client
        .post<unknown>('/parking/recommendations/evaluation-outcomes', body, {
          signal: options?.signal,
        })
        .then((r) =>
          parseResponse(rankingEvaluationOutcomeResponseSchema, r.data, outcomeParse),
        );
    },

    /** Municipal facility detail — same DTO as nearby items. */
    getMunicipalFacility(facilityId: string, options?: RequestOptions): Promise<MunicipalFacility> {
      return withUuidPathId(facilityId, 'facilityId', (id) =>
        client
          .get<MunicipalFacility>(`/parking/facilities/${id}`, { signal: options?.signal })
          .then((r) => r.data),
      );
    },

    getSpot(spotId: string, options?: RequestOptions): Promise<PublicSpot> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client
          .get<PublicSpot>(`/parking/spots/${id}`, { signal: options?.signal })
          .then((r) => r.data),
      );
    },

    /**
     * Short-lived signed URL for a spot photo.
     * Fetch on demand when rendering — URLs expire (~5m); do not cache long.
     * `variant: 'small'` asks for the downscaled copy; a parking-service that does not know the
     * parameter answers the original, so read the answer with `effectiveMediaVariant`.
     */
    getSpotMediaAccessUrl(
      spotId: string,
      options?: MediaAccessUrlOptions,
    ): Promise<SpotMediaAccessUrl> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client
          .get<SpotMediaAccessUrl>(`/parking/spots/${id}/media-access-url`, {
            signal: options?.signal,
            ...mediaVariantParams(options?.variant),
          })
          .then((r) => r.data),
      );
    },

    createParkingSpot(body: CreateSpotRequest, idempotencyKey: string): Promise<Spot> {
      return client
        .post<Spot>('/parking/spots', body, {
          headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
        })
        .then((r) => r.data);
    },

    verifySpot(spotId: string, body: VerifySpotRequest, idempotencyKey: string): Promise<PublicSpot> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client
          .post<PublicSpot>(`/parking/spots/${id}/verify`, body, {
            headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
          })
          .then((r) => r.data),
      );
    },

    claimSpot(spotId: string, idempotencyKey: string): Promise<PublicSpot> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client
          .post<PublicSpot>(`/parking/spots/${id}/claim`, null, {
            headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
          })
          .then((r) => r.data),
      );
    },

    /**
     * Takes back one of the caller's own spots while it waits for its check or is listed; it then is
     * `EXPIRED` with the end reason `WITHDRAWN_BY_OWNER`. Safe to repeat. A parking-service older than
     * this answers 404 without `SPOT_NOT_FOUND`, or 405.
     */
    withdrawSpot(spotId: string): Promise<Spot> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client.post<Spot>(`/parking/spots/${id}/withdraw`).then((r) => r.data),
      );
    },

    /**
     * The caller's spots, newest first: all of them, or only the newest `limit` (1 to
     * {@link MY_SPOTS_MAX_LIMIT}). A parking-service older than the parameter ignores it and
     * answers all of them.
     */
    getMySpots(options?: MySpotsOptions): Promise<Spot[]> {
      const limit = options?.limit;
      if (limit !== undefined && !isMySpotsLimit(limit)) {
        return Promise.reject(
          new ValidationError(400, {
            code: 'INVALID_REQUEST',
            message: `limit must be a whole number from 1 to ${MY_SPOTS_MAX_LIMIT}.`,
            traceId: '',
            timestamp: new Date().toISOString(),
            fieldErrors: [{ field: 'limit', message: `must be between 1 and ${MY_SPOTS_MAX_LIMIT}` }],
          }),
        );
      }
      return client
        .get<Spot[]>('/parking/my-spots', {
          signal: options?.signal,
          ...(limit === undefined ? {} : { params: { limit } }),
        })
        .then((r) => r.data);
    },

    getMySpot(spotId: string, options?: RequestOptions): Promise<Spot> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client.get<Spot>(`/parking/my-spots/${id}`, { signal: options?.signal }).then((r) => r.data),
      );
    },

    /**
     * MODERATOR or ADMIN (403 FORBIDDEN otherwise, #808): the spots waiting for a review
     * decision, oldest first, each with its submission time and the moment an approval stops
     * publishing it. `moderationApi.decideSpotReview` decides one; `getSpotMediaAccessUrl`
     * gives a moderator the photo of a spot in review.
     */
    getSpotReviewQueue(options?: RequestOptions): Promise<SpotReviewQueueItem[]> {
      return client
        .get<SpotReviewQueueItem[]>('/parking/review-queue', { signal: options?.signal })
        .then((r) => r.data);
    },

    startParkingSession(
      body: StartParkingSessionRequest,
      idempotencyKey: string,
    ): Promise<ParkingSessionResponse> {
      return client
        .post<unknown>('/parking/sessions', body, {
          headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
        })
        .then((r) => parseResponse(parkingSessionResponseSchema, r.data, sessionParse));
    },

    getActiveParkingSession(signal?: AbortSignal): Promise<ParkingSessionResponse | null> {
      return client.get<unknown>('/parking/sessions/active', { signal }).then((r) => {
        if (r.status === 204) {
          return null;
        }
        return parseResponse(parkingSessionResponseSchema, r.data, sessionParse);
      });
    },

    /**
     * Effective confirm / reminder / auto-complete thresholds from parking-service.
     * Single source of truth — clients must not hardcode these windows.
     */
    getParkingSessionLifecycleConfig(
      signal?: AbortSignal,
    ): Promise<ParkingSessionLifecycleConfig> {
      return client
        .get<unknown>('/parking/sessions/lifecycle-config', { signal })
        .then((r) =>
          parseResponse(parkingSessionLifecycleConfigSchema, r.data, lifecycleParse),
        );
    },

    completeParkingSession(
      sessionId: string,
      idempotencyKey: string,
    ): Promise<ParkingSessionResponse> {
      return withUuidPathId(sessionId, 'sessionId', (id) =>
        client
          .post<unknown>(`/parking/sessions/${id}/complete`, null, {
            headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
          })
          .then((r) => parseResponse(parkingSessionResponseSchema, r.data, sessionParse)),
      );
    },

    /**
     * Extends the ACTIVE confirmation window (lastConfirmedAt = now).
     * No Idempotency-Key — safe to retry; overwrites the heartbeat.
     */
    confirmActiveParkingSession(sessionId: string): Promise<ParkingSessionResponse> {
      return withUuidPathId(sessionId, 'sessionId', (id) =>
        client
          .post<unknown>(`/parking/sessions/${id}/confirm-active`, null)
          .then((r) => parseResponse(parkingSessionResponseSchema, r.data, sessionParse)),
      );
    },

    cancelParkingSession(
      sessionId: string,
      idempotencyKey: string,
    ): Promise<ParkingSessionResponse> {
      return withUuidPathId(sessionId, 'sessionId', (id) =>
        client
          .post<unknown>(`/parking/sessions/${id}/cancel`, null, {
            headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
          })
          .then((r) => parseResponse(parkingSessionResponseSchema, r.data, sessionParse)),
      );
    },

    getParkingSessionHistory(
      params: ParkingSessionHistoryParams,
      signal?: AbortSignal,
    ): Promise<ParkingSessionHistoryResponse> {
      return client
        .get<unknown>('/parking/sessions/history', {
          params: toDefinedParams(params),
          signal,
        })
        .then((r) =>
          parseResponse(parkingSessionHistoryResponseSchema, r.data, historyParse),
        );
    },

    /**
     * Hard-delete one terminal ParkingSession (S1-P0-07 / S1-P0-11).
     * HTTP 204 is success for deleted, already absent, and foreign ids (opaque).
     * ACTIVE targets return 409 via the typed ConflictError path.
     * No body, no Idempotency-Key, no client-controlled userId.
     */
    deleteParkingSession(sessionId: string): Promise<void> {
      return withUuidPathId(sessionId, 'sessionId', (id) =>
        client.delete(`/parking/sessions/${id}`).then(() => undefined),
      );
    },

    /**
     * Hard-delete all terminal ParkingSession history for the caller.
     * ACTIVE sessions are preserved by the backend. Repeated calls return 204.
     */
    deleteParkingSessionHistory(): Promise<void> {
      return client.delete('/parking/sessions/history').then(() => undefined);
    },
  };
}

export type ParkingApi = ReturnType<typeof createParkingApi>;
