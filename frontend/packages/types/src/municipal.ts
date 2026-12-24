/**
 * Municipal parking facility contracts — mirrors parking-service
 * `MunicipalFacilityResponse` (read-only discovery; WEB-MUNI-01).
 *
 * Separate inventory from community {@link PublicSpot}. Do not fuse types.
 */

/** Facility physical class — mirrors `MunicipalFacilityType`. */
export const MUNICIPAL_FACILITY_TYPES = ['ON_STREET', 'OFF_STREET', 'UNKNOWN'] as const;

export type MunicipalFacilityType = (typeof MUNICIPAL_FACILITY_TYPES)[number];

/** Access restriction — mirrors `MunicipalAccessClassification`. */
export const MUNICIPAL_ACCESS_CLASSIFICATIONS = [
  'PUBLIC',
  'CUSTOMERS',
  'PERMISSIVE',
  'PRIVATE',
  'RESIDENTS',
  'RESTRICTED',
  'UNKNOWN',
] as const;

export type MunicipalAccessClassification = (typeof MUNICIPAL_ACCESS_CLASSIFICATIONS)[number];

/**
 * Occupancy / availability freshness — mirrors `MunicipalOccupancyFreshness`.
 * OSM inventory typically publishes UNAVAILABLE for live occupancy.
 */
export const MUNICIPAL_OCCUPANCY_FRESHNESS = [
  'LIVE',
  'AGING',
  'STALE',
  'UNAVAILABLE',
  'INVALID',
] as const;

export type MunicipalOccupancyFreshness = (typeof MUNICIPAL_OCCUPANCY_FRESHNESS)[number];

/** What the city's feed says about a car park now — mirrors `MunicipalOpenState`. */
export const MUNICIPAL_OPEN_STATES = ['OPEN', 'CLOSED'] as const;

export type MunicipalOpenState = (typeof MUNICIPAL_OPEN_STATES)[number];

/** `HH:mm`, local time in Türkiye. `closes` can be earlier than `opens` (after midnight), and `24:00` or `00:00`. */
export interface MunicipalOpeningHours {
  opens: string;
  closes: string;
}

/** `GET /parking/facilities/nearby` query params. Canonical radius is {@code radiusMeters}. */
export interface MunicipalFacilityNearbyParams {
  lat: number;
  lng: number;
  /** Canonical search radius in meters (preferred). */
  radiusMeters?: number;
  /**
   * Legacy alias accepted by the API client when mapping to {@code radiusMeters}.
   * Prefer {@link radiusMeters}.
   */
  radius?: number;
  limit?: number;
}

/**
 * Public municipal facility view — mirrors `MunicipalFacilityResponse`.
 * Field names and nullability match the backend JSON contract; do not reshape.
 */
export interface MunicipalFacility {
  id: string;
  displayName: string | null;
  operatorName: string | null;
  facilityType: MunicipalFacilityType;
  addressText: string | null;
  latitude: number;
  longitude: number;
  capacityTotal: number | null;
  availableSpaces: number | null;
  /** Optional; present only with live/aging occupancy when the source supplies it. */
  occupiedSpaces: number | null;
  freshness: MunicipalOccupancyFreshness | null;
  attribution: string | null;
  sourceLabel: string | null;
  lastUpdatedAt: string | null;
  contributingSourceKeys: string[] | null;
  selectedFieldProvenanceSummary: Record<string, string> | null;
  /** Always null on the public contract (DATA-WP-09); retained for JSON compatibility. */
  registryConfidenceOrReviewStatus: string | null;
  availabilitySource: string | null;
  availabilityFreshness: MunicipalOccupancyFreshness | null;
  availabilityObservationTimestamp: string | null;
  /** Access restriction — prefer showing before the user chooses a facility. */
  accessClassification?: MunicipalAccessClassification | null;
  /**
   * The city's word on a reading that is not stale. Null when nothing is known about now, which is
   * not "open"; absent from an older server.
   */
  openState?: MunicipalOpenState | null;
  /**
   * Day (`YYYY-MM-DD`) of the city's list this row was copied from: İZELMAN's car parks and streets come from
   * lists of November 2022. Null for a car park that is read live; absent from an older server.
   */
  sourceListDate?: string | null;
  /**
   * One pair of hours: the city names no other for any day it mentions, which is not "every day". Null when they are
   * unknown, differ by weekday or go around the clock.
   */
  openingHours?: MunicipalOpeningHours | null;
  /** `true`: the city says 24 hours. Says nothing about now: ask `openState`. */
  openAroundTheClock?: boolean | null;
  /** The city's word on paying; null is not "free". */
  paid?: boolean | null;
  /** The first minutes that cost nothing; 0 is "none". */
  firstFreeMinutes?: number | null;
}

export type MunicipalFacilityResponse = MunicipalFacility;

/**
 * `GET /parking/facilities/nearby` with its `X-Parkio-Roadside-Published` header: whether
 * `GET /parking/roadside/nearby` is published. Null when the header is absent (an older server):
 * then behave as before.
 */
export interface MunicipalFacilityNearbyResult {
  facilities: MunicipalFacility[];
  roadsidePublished: boolean | null;
}
