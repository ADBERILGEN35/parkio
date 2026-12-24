import { MUNICIPAL_CANONICAL_LABEL_OSM, municipalDataSourceLabels } from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import type { TFunction } from 'i18next';

/**
 * Whether a municipality is among a car park's sources. OpenStreetMap lists every kind of car park,
 * so one known from there alone is not called municipal.
 */
export function hasMunicipalSource(
  facility: Pick<MunicipalFacility, 'contributingSourceKeys' | 'sourceLabel'>,
): boolean {
  return municipalDataSourceLabels(facility).some((label) => label !== MUNICIPAL_CANONICAL_LABEL_OSM);
}

/** What a car park is called: its name, else its address, else what it is. */
export function carParkName(facility: MunicipalFacility, t: TFunction): string {
  return (
    facility.displayName?.trim() ||
    facility.addressText?.trim() ||
    t(hasMunicipalSource(facility) ? 'municipal.unnamedFacility' : 'assistant.titleFallback.offStreet', { ns: 'map' })
  );
}

/** What the map says when a car park is chosen on it. */
export function carParkSelectedText(facility: MunicipalFacility, t: TFunction): string {
  return t(hasMunicipalSource(facility) ? 'mapSelection.municipal' : 'mapSelection.carPark', {
    ns: 'map',
    name: carParkName(facility, t),
  });
}
