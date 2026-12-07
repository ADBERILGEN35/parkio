/**
 * Discovery helpers for the `/map` results experience.
 *
 * The pure, backend-faithful calculations (haversine distance, distance/relative
 * time formatting, distance enrichment, presentation filtering and sorting) now
 * live in the framework-agnostic {@link @parkio/geo} package so web and mobile
 * share one implementation — there is no forked business logic. This module
 * re-exports them unchanged to keep existing web import paths stable.
 */
import { formatDistance as formatDistanceInLocale } from '@parkio/geo';
import { normalizeLocale, type ParkioLocale } from '@parkio/types';
import i18n from 'i18next';

/**
 * A distance in the active language: "1,4 km" in Turkish, "1.4 km" in English (#680).
 * Pass `locale` to format for another language.
 */
export function formatDistance(meters: number, locale?: ParkioLocale): string {
  return formatDistanceInLocale(meters, locale ?? normalizeLocale(i18n.language));
}

export {
  type SpotWithDistance,
  type SpotSort,
  type SpotFilters,
  SPOT_SORT_LABELS,
  EMPTY_FILTERS,
  hasActiveFilters,
  haversineMeters,
  withDistance,
  withoutExpiredSpots,
  filterSpots,
  sortSpots,
  availableSorts,
  defaultSort,
  availableStatuses,
  type MunicipalAvailabilityFilter,
  type MunicipalFacilityFilters,
  MUNICIPAL_AVAILABILITY_FILTERS,
  EMPTY_MUNICIPAL_FILTERS,
  hasActiveMunicipalFilters,
  municipalAvailabilityBucket,
  hasMunicipalProvenance,
  availableMunicipalSourceLabels,
  availableMunicipalFacilityTypes,
  filterMunicipalFacilities,
} from '@parkio/geo';
