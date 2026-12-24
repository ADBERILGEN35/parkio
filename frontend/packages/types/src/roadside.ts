import type { MunicipalOpeningHours } from './municipal';

/** Authenticated roadside nearby inventory (`GET /parking/roadside/nearby`). */
export interface RoadsideSegmentNearbyParams {
  lat: number;
  lng: number;
  radiusMeters?: number;
  limit?: number;
}

/**
 * Roadside segment row — mirrors parking-service `RoadsideParkingController.RoadsideView`.
 * Separate inventory from {@link MunicipalFacility}; map UX may project into facility shape.
 */
export interface RoadsideSegment {
  id: string;
  displayName: string | null;
  district: string | null;
  neighborhood: string | null;
  address: string | null;
  latitude: number;
  longitude: number;
  capacityTotal: number | null;
  availableSpaces: number | null;
  sourceAgeClassification: string | null;
  attribution: string | null;
  legalStatusUnknown: boolean;
  /** Null since {@link sourceListDate} exists: nobody reads a street; an older server sends its import time here. */
  updatedAt: string | null;
  /** Day (`YYYY-MM-DD`) of the city's list this street was copied from. */
  sourceListDate?: string | null;
  /** Hours of the list, as in `MunicipalFacility`. */
  openingHours?: MunicipalOpeningHours | null;
  openAroundTheClock?: boolean | null;
}

/** Stable public/authenticated source label for İZELMAN roadside projections. */
export const IZELMAN_ROADSIDE_SOURCE_LABEL = 'İZELMAN roadside';
