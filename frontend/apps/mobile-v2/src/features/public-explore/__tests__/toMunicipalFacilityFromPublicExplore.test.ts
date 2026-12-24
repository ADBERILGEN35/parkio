import type { PublicExploreFacility } from '@parkio/types';
import { toMunicipalFacilityFromPublicExplore } from '../toMunicipalFacilityFromPublicExplore';

const publicFacility: PublicExploreFacility = {
  id: 'pub-1',
  displayName: 'Alsancak',
  operatorName: 'İZUM',
  facilityType: 'OFF_STREET',
  addressText: 'İzmir',
  latitude: 38.43,
  longitude: 27.14,
  capacityTotal: 80,
  availableSpaces: 5,
  availabilityFreshness: 'LIVE',
  dataUpdatedAt: '2026-09-01T10:00:00Z',
  sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
  attribution: 'İZUM',
};

describe('toMunicipalFacilityFromPublicExplore', () => {
  it('maps public fields without inventing private provenance', () => {
    const mapped = toMunicipalFacilityFromPublicExplore(publicFacility);
    expect(mapped).toMatchObject({
      id: 'pub-1',
      displayName: 'Alsancak',
      availableSpaces: 5,
      capacityTotal: 80,
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: '2026-09-01T10:00:00Z',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      attribution: 'İZUM',
      occupiedSpaces: null,
      contributingSourceKeys: null,
      selectedFieldProvenanceSummary: null,
    });
  });

  it('keeps what the city says about now (DQ-1), the day of its list (DQ-4), hours and paying', () => {
    const fromTheCity = {
      openState: 'CLOSED',
      sourceListDate: '2022-11-28',
      openingHours: { opens: '07:00', closes: '23:00' },
      openAroundTheClock: false,
      paid: true,
      firstFreeMinutes: 15,
    } as const;
    expect(toMunicipalFacilityFromPublicExplore({ ...publicFacility, ...fromTheCity })).toMatchObject(fromTheCity);

    const fromAnOlderServer = toMunicipalFacilityFromPublicExplore(publicFacility);
    expect(fromAnOlderServer.openState ?? null).toBeNull();
    expect(fromAnOlderServer.sourceListDate ?? null).toBeNull();
  });
});
