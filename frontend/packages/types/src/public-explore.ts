import type {
  MunicipalFacilityType,
  MunicipalOccupancyFreshness,
  MunicipalOpeningHours,
  MunicipalOpenState,
} from './municipal';

/** Anonymous public explore facility row (reviewed municipal sources only). */
export interface PublicExploreFacility {
  id: string;
  displayName: string | null;
  operatorName: string | null;
  facilityType: MunicipalFacilityType;
  addressText: string | null;
  latitude: number;
  longitude: number;
  capacityTotal: number | null;
  availableSpaces: number | null;
  availabilityFreshness: MunicipalOccupancyFreshness;
  dataUpdatedAt: string | null;
  sourceLabel: string;
  attribution: string;
  /** Missing access metadata is UNKNOWN — never implied public. */
  accessClassification?: string | null;
  /** The city's word on a reading that is not stale; null or absent: nothing is known about now. */
  openState?: MunicipalOpenState | null;
  /** Day (`YYYY-MM-DD`) of the city's list this row was copied from; null for a row that is read live. */
  sourceListDate?: string | null;
  /** Hours and words about paying, as in `MunicipalFacility`. */
  openingHours?: MunicipalOpeningHours | null;
  openAroundTheClock?: boolean | null;
  paid?: boolean | null;
  firstFreeMinutes?: number | null;
}

/**
 * Anonymous discovery envelope. Hidden municipal rows are never included.
 * communitySpotCountInScope is always null on the public surface (withheld —
 * not a factual zero). Exact community counts under free lat/lng/radius were
 * removed for PA-06 / G06 aggregate-privacy remediation.
 */
export interface PublicExploreDiscovery {
  facilities: PublicExploreFacility[];
  municipalTotalInScope: number;
  municipalHiddenCount: number;
  communitySpotCountInScope: number | null;
  /**
   * When the server built this answer (an ISO-8601 instant, the server's clock): show "as of" from
   * it rather than from when a cache handed it over. Absent from an older server.
   */
  generatedAt?: string;
}
