import type { MunicipalFacility } from '@parkio/types';
import { translatorFor } from '@/i18n/translate';
import { municipalAccessLabels, toMapMunicipalMarker } from '../municipalMapMarker';
import { municipalOccupancyLabels, municipalOccupancyState } from '../occupancyState';
import { presentMunicipalFacility } from '../presentMunicipalFacility';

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

/** DQ-1: a closed car park read "Herkese açık" and "Canlı doluluk paylaşılmıyor". */
describe('a car park that the city calls closed', () => {
  const READ_AT = '2026-12-24T10:00:00Z';
  const minutesLater = (minutes: number) => ({
    nowMs: Date.parse(READ_AT) + minutes * 60_000,
    receivedAtMs: Date.parse(READ_AT),
  });
  const closed = {
    id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
    displayName: 'Konak',
    facilityType: 'OFF_STREET',
    latitude: 38.42,
    longitude: 27.14,
    capacityTotal: 120,
    availableSpaces: null,
    freshness: 'UNAVAILABLE',
    availabilityFreshness: 'UNAVAILABLE',
    lastUpdatedAt: READ_AT,
    openState: 'CLOSED',
    accessClassification: 'PUBLIC',
    contributingSourceKeys: [],
  } as unknown as MunicipalFacility;
  const stateOf = (overrides: Partial<MunicipalFacility>, minutes: number) =>
    municipalOccupancyState(presentMunicipalFacility({ ...closed, ...overrides }, minutesLater(minutes)));

  it('is closed, or out of service where it is a street, while the reading holds', () => {
    expect(stateOf({}, 1)).toBe('closed');
    expect(stateOf({ facilityType: 'ON_STREET' }, 14)).toBe('out_of_service');
  });

  it('is only out of date after a quarter of an hour: nobody knows whether it has opened since', () => {
    expect(stateOf({}, 15)).toBe('stale_live');
  });

  it.each(['OPEN', null, undefined] as const)('is not worked out from %s', (openState) => {
    expect(stateOf({ openState }, 1)).toBe('static');
  });

  it('says so on its pin in place of who may park there', () => {
    const t = translatorFor('tr');
    const marker = toMapMunicipalMarker(closed, {
      unnamedLabel: 'Belediye otoparkı',
      occupancyLabels: municipalOccupancyLabels(t),
      accessLabels: municipalAccessLabels(t),
      clock: minutesLater(1),
    });
    expect(marker).toMatchObject({
      occupancyKind: 'closed',
      accessibilityLabel: 'Belediye otoparkı: Konak, Şu anda kapalı',
    });
  });
});
