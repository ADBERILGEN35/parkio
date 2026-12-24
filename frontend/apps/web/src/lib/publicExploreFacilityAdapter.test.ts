import { describe, expect, it } from 'vitest';
import type { PublicExploreFacility } from '@parkio/types';
import { publicExploreAnswerTime, toMunicipalFacilityFromPublicExplore } from './publicExploreFacilityAdapter';

describe('publicExploreAnswerTime', () => {
  const readAt = Date.parse('2026-12-22T10:00:00Z');

  it('is when the server built an answer that the browser cache handed over later', () => {
    expect(publicExploreAnswerTime(readAt, '2026-12-22T09:58:30Z')).toBe(readAt - 90_000);
  });

  it('is never after the answer was read, whatever the server clock says', () => {
    expect(publicExploreAnswerTime(readAt, '2026-12-22T10:20:00Z')).toBe(readAt);
  });

  it('goes back no further than the cache may keep an answer: the rest is a wrong device clock', () => {
    expect(publicExploreAnswerTime(readAt, '2026-12-22T08:00:00Z')).toBe(readAt - 150_000);
  });

  it.each([undefined, null, '', 'yesterday'])('is when it was read when the server says %j', (generatedAt) => {
    expect(publicExploreAnswerTime(readAt, generatedAt)).toBe(readAt);
  });

  it('stays unknown while there is no answer', () => {
    expect(publicExploreAnswerTime(0, '2026-12-22T09:58:30Z')).toBe(0);
  });
});

describe('toMunicipalFacilityFromPublicExplore', () => {
  it('maps public explore DTO onto canonical municipal fields without inventing live occupancy', () => {
    const input: PublicExploreFacility = {
      id: 'fac-1',
      displayName: 'Konak',
      operatorName: 'IZUM',
      facilityType: 'OFF_STREET',
      addressText: 'Izmir',
      latitude: 38.4,
      longitude: 27.1,
      capacityTotal: 10,
      availableSpaces: 3,
      availabilityFreshness: 'STALE',
      dataUpdatedAt: '2026-09-01T00:00:00Z',
      sourceLabel: 'IZUM',
      attribution: 'CC BY 4.0',
    };

    const mapped = toMunicipalFacilityFromPublicExplore(input);
    expect(mapped.id).toBe(input.id);
    expect(mapped.availabilityFreshness).toBe('STALE');
    expect(mapped.freshness).toBe('STALE');
    expect(mapped.occupiedSpaces).toBeNull();
    expect(mapped.contributingSourceKeys).toBeNull();
    expect(mapped.lastUpdatedAt).toBe(input.dataUpdatedAt);

    const dated = toMunicipalFacilityFromPublicExplore({ ...input, openState: 'CLOSED', sourceListDate: '2022-11-28' });
    expect(dated).toMatchObject({ openState: 'CLOSED', sourceListDate: '2022-11-28' });

    const terms = {
      openingHours: { opens: '08:00', closes: '22:00' },
      openAroundTheClock: false,
      paid: true,
      firstFreeMinutes: 15,
    };
    expect(toMunicipalFacilityFromPublicExplore({ ...input, ...terms })).toMatchObject(terms);
  });
});
