import type { MunicipalFacility } from '@parkio/types';
import { translatorFor } from '@/i18n/translate';
import { toMapMunicipalMarker } from '../municipalMapMarker';
import { municipalOccupancyLabels, municipalOccupancyState } from '../occupancyState';

/** MM-10: web says "Dolu" in list, card, page and pin since #1046. */
describe('municipalOccupancyState', () => {
  it.each([
    ['live', 0, 'full'],
    ['aging', 0, 'full_aging'],
    ['live', 3, 'live'],
    ['aging', 3, 'aging'],
    ['stale_live', 0, 'stale_live'],
    ['static', null, 'static'],
  ] as const)('%s with %s free is %s', (occupancyKind, availableSpaces, state) => {
    expect(municipalOccupancyState({ occupancyKind, availableSpaces })).toBe(state);
  });

  it('names a full car park on its pin', () => {
    const marker = toMapMunicipalMarker(
      {
        id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
        displayName: 'Konak',
        latitude: 38.42,
        longitude: 27.14,
        capacityTotal: 20,
        availableSpaces: 0,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        contributingSourceKeys: [],
      } as unknown as MunicipalFacility,
      { unnamedLabel: 'Belediye otoparkı', occupancyLabels: municipalOccupancyLabels(translatorFor('tr')) },
    );
    expect(marker).toMatchObject({ occupancyKind: 'full' });
    expect(marker?.accessibilityLabel).toContain('Dolu');
  });
});
