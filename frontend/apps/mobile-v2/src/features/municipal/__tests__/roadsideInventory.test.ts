import { IZELMAN_ROADSIDE_SOURCE_LABEL, type RoadsideSegment } from '@parkio/types';
import {
  hasFacilityDetailPage,
  toMunicipalFacilityFromRoadside,
  withRoadside,
} from '../roadsideInventory';

const segment: RoadsideSegment = {
  id: 'street',
  displayName: 'Synthetic street 7',
  district: 'KONAK',
  neighborhood: 'ALSANCAK',
  address: 'Synthetic address',
  latitude: 38.42,
  longitude: 27.14,
  capacityTotal: 24,
  availableSpaces: null,
  sourceAgeClassification: null,
  attribution: null,
  legalStatusUnknown: true,
  updatedAt: '2026-12-01T03:00:00Z',
};

describe('street car parks beside the car parks', () => {
  it('take the shape of a car park without a reading', () => {
    expect(toMunicipalFacilityFromRoadside(segment)).toMatchObject({
      facilityType: 'ON_STREET',
      addressText: 'Synthetic address',
      capacityTotal: 24,
      availableSpaces: null,
      availabilityFreshness: 'UNAVAILABLE',
      lastUpdatedAt: null,
      accessClassification: 'UNKNOWN',
      sourceLabel: IZELMAN_ROADSIDE_SOURCE_LABEL,
    });
  });

  it('are listed once, and leave a list without them as it is', () => {
    const street = toMunicipalFacilityFromRoadside(segment);
    const carPark = { ...street, id: 'car-park' };
    expect(withRoadside([carPark], [street]).map(({ id }) => id)).toEqual(['car-park', 'street']);
    const both = [carPark, street];
    expect(withRoadside(both, [street])).toBe(both);
  });

  it('have a page only where the server sends the date of their list', () => {
    expect(hasFacilityDetailPage(toMunicipalFacilityFromRoadside(segment))).toBe(false);
    for (const sourceListDate of ['2022-11-25', null]) {
      expect(
        hasFacilityDetailPage(toMunicipalFacilityFromRoadside({ ...segment, sourceListDate })),
      ).toBe(true);
    }
    expect(hasFacilityDetailPage({ sourceLabel: 'OpenStreetMap' })).toBe(true);
  });
});
