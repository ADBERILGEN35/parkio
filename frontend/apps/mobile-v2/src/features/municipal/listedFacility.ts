import type { QueryClient } from '@tanstack/react-query';
import type { MunicipalFacility, MunicipalFacilityNearbyResult, RoadsideSegment } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { toMunicipalFacilityFromRoadside } from './roadsideInventory';

/**
 * A car park as the newest list of the map holds it, and when that list came: the server answers list and page with the
 * same record. Undefined when no list has it, as for a link or a favourite in another city.
 */
export function listedFacility(
  client: QueryClient,
  facilityId: string,
): { facility: MunicipalFacility; updatedAt: number } | undefined {
  const cache = client.getQueryCache();
  const carParks = cache.findAll({ queryKey: parkingKeys.municipalNearbyRoot() }).map(({ state }) => ({
    facility: (state.data as MunicipalFacilityNearbyResult | undefined)?.facilities.find(
      ({ id }) => id === facilityId,
    ),
    updatedAt: state.dataUpdatedAt,
  }));
  const streets = cache.findAll({ queryKey: parkingKeys.roadsideNearbyRoot() }).map(({ state }) => {
    const street = (state.data as RoadsideSegment[] | undefined)?.find(({ id }) => id === facilityId);
    return {
      facility: street && toMunicipalFacilityFromRoadside(street),
      updatedAt: state.dataUpdatedAt,
    };
  });
  return [...carParks, ...streets]
    .flatMap(({ facility, updatedAt }) => (facility ? [{ facility, updatedAt }] : []))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}
