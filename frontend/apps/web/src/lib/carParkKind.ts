import { MUNICIPAL_CANONICAL_LABEL_OSM, municipalDataSourceLabels } from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import { isIzelmanRoadsideFacility } from './roadsideInventory';

/**
 * Whether a municipality is among a car park's sources. OpenStreetMap lists every kind of car park,
 * so one known from there alone is not called municipal.
 */
export function hasMunicipalSource(facility: MunicipalFacility): boolean {
  return (
    // Explore sends no source keys, and the label of these alone is not one of the known names.
    isIzelmanRoadsideFacility(facility) ||
    municipalDataSourceLabels(facility).some((label) => label !== MUNICIPAL_CANONICAL_LABEL_OSM)
  );
}
