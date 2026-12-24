import {
  formatMunicipalDataSourcesLine,
  municipalAvailabilityCopyKey,
  municipalClosedNow,
  municipalDataSourceLabels,
  municipalFreshnessCopyKey,
  municipalOccupancyPresentationKind,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type {
  MunicipalAccessClassification,
  MunicipalFacility,
  MunicipalFacilityType,
} from '@parkio/types';

/**
 * Semantic status role for future Badge / Chip coloring.
 * Not a color token — map to theme in a later UI package.
 */
export type MunicipalStatusRole = 'live' | 'warning' | 'inactive' | 'error';

/** Icon intent for MaterialCommunityIcons — concrete glyph chosen in UI packages. */
export type MunicipalIconIntent = 'live' | 'stale' | 'static' | 'invalid';

/**
 * Thin mobile view-model over shared `@parkio/geo` municipal helpers.
 * No React Native components. Never exposes raw source keys, coordinates,
 * provenance maps, or ETL identifiers.
 */
export interface MunicipalFacilityPresentation {
  sourceLabels: string[];
  sourceLine: string | null;
  occupancyKind: MunicipalOccupancyPresentationKind;
  statusRole: MunicipalStatusRole;
  iconIntent: MunicipalIconIntent;
  /** Shared geo i18n key under `map.municipal` (web namespace) — wire in a later package. */
  availabilityCopyKey: string;
  freshnessCopyKey: string;
  displayName: string | null;
  operatorName: string | null;
  facilityType: MunicipalFacilityType;
  addressText: string | null;
  availableSpaces: number | null;
  occupiedSpaces: number | null;
  capacityTotal: number | null;
  lastUpdatedAt: string | null;
  /** Day (`YYYY-MM-DD`) of the city's list that all of this comes from; null when it is read live. */
  sourceListDate: string | null;
  /** What the city says about hours and paying; not "24 saat açık" while it calls the car park closed. */
  terms: Required<Pick<MunicipalFacility, 'openingHours' | 'openAroundTheClock' | 'paid' | 'firstFreeMinutes'>>;
  /** The city calls it closed, on a reading that still holds (DQ-1). */
  closedNow: boolean;
  /**
   * Access restriction to show before the user chooses the facility (#683); null when absent, and while the car park
   * is closed: "Herkese açık" beside "Şu anda kapalı" reads as if it were open.
   */
  accessClassification: MunicipalAccessClassification | null;
}

/** How an access restriction reads at a glance: open to all, restricted, or not known. */
export type MunicipalAccessIntent = 'open' | 'restricted' | 'unknown';

export function municipalAccessIntent(access: MunicipalAccessClassification): MunicipalAccessIntent {
  if (access === 'PUBLIC' || access === 'PERMISSIVE') return 'open';
  if (access === 'UNKNOWN') return 'unknown';
  return 'restricted';
}

function statusRoleFor(
  kind: MunicipalOccupancyPresentationKind,
): MunicipalStatusRole {
  switch (kind) {
    case 'live':
    case 'aging':
      return 'live';
    case 'stale_live':
      return 'warning';
    case 'invalid':
      return 'error';
    case 'static':
    default:
      return 'inactive';
  }
}

function iconIntentFor(
  kind: MunicipalOccupancyPresentationKind,
): MunicipalIconIntent {
  switch (kind) {
    case 'live':
    case 'aging':
      return 'live';
    case 'stale_live':
      return 'stale';
    case 'invalid':
      return 'invalid';
    case 'static':
    default:
      return 'static';
  }
}

/**
 * Present a municipal facility for future mobile UI without leaking raw metadata.
 * Occupancy metrics are preserved (including nulls) for detail screens.
 *
 * Pass the screen clock and the query's receive time (#669): a cached live answer is then
 * downgraded once its observation is older than the shared freshness bounds, skew-safely
 * (see `municipalObservationAgeMs`). Without it, the server's classification is used as is.
 */
export function presentMunicipalFacility(
  facility: MunicipalFacility,
  clock?: MunicipalFreshnessClock,
): MunicipalFacilityPresentation {
  const occupancyKind = municipalOccupancyPresentationKind(facility, clock);
  const closedNow = municipalClosedNow(facility, clock);
  return {
    sourceLabels: municipalDataSourceLabels(facility),
    sourceLine: formatMunicipalDataSourcesLine(facility),
    occupancyKind,
    statusRole: statusRoleFor(occupancyKind),
    iconIntent: iconIntentFor(occupancyKind),
    availabilityCopyKey: municipalAvailabilityCopyKey(occupancyKind),
    freshnessCopyKey: municipalFreshnessCopyKey(occupancyKind),
    displayName: facility.displayName,
    operatorName: facility.operatorName,
    facilityType: facility.facilityType,
    addressText: facility.addressText,
    availableSpaces: facility.availableSpaces,
    occupiedSpaces: facility.occupiedSpaces,
    capacityTotal: facility.capacityTotal,
    lastUpdatedAt: facility.lastUpdatedAt,
    sourceListDate: facility.sourceListDate ?? null,
    terms: {
      openingHours: facility.openingHours ?? null,
      openAroundTheClock: closedNow ? null : (facility.openAroundTheClock ?? null),
      paid: facility.paid ?? null,
      firstFreeMinutes: facility.firstFreeMinutes ?? null,
    },
    closedNow,
    accessClassification: closedNow ? null : (facility.accessClassification ?? null),
  };
}
