import { MUNICIPAL_CANONICAL_LABEL_OSM, municipalDataSourceLabels } from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';

/**
 * Whether a municipality is among a car park's sources. OpenStreetMap lists every kind of car park,
 * so one known from there alone is not called municipal.
 */
export function hasMunicipalSource(
  facility: Pick<MunicipalFacility, 'contributingSourceKeys' | 'sourceLabel'>,
): boolean {
  return municipalDataSourceLabels(facility).some((label) => label !== MUNICIPAL_CANONICAL_LABEL_OSM);
}
