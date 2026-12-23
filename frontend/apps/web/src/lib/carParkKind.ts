import { MUNICIPAL_CANONICAL_LABEL_OSM, municipalDataSourceLabels } from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';

/**
 * Whether a municipality is among a car park's sources. OpenStreetMap lists every kind of car park,
 * so one known from there alone is not called municipal.
 */
export function hasMunicipalSource(
  facility: Pick<MunicipalFacility, 'contributingSourceKeys' | 'sourceLabel'>,
): boolean {
  // Explore and the recommendations send no source keys, and the known names are compared without the
  // Turkish İ, which the server writes in "İZELMAN A.Ş.".
  const sourceLabel = facility.sourceLabel?.replaceAll('İ', 'I') ?? null;
  return municipalDataSourceLabels({ ...facility, sourceLabel }).some(
    (label) => label !== MUNICIPAL_CANONICAL_LABEL_OSM,
  );
}
