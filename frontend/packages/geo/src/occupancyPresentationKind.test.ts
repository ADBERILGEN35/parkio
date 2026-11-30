import { MUNICIPAL_OCCUPANCY_FRESHNESS, type MunicipalFacility } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import { municipalOccupancyPresentationKind } from './municipalOccupancyPresentation';
import { occupancyPresentationKind } from './occupancyPresentationKind';

describe('occupancyPresentationKind (#679 review)', () => {
  it('classifies every freshness the server sends', () => {
    expect(occupancyPresentationKind('LIVE', 12)).toBe('live');
    expect(occupancyPresentationKind('AGING', 12)).toBe('aging');
    expect(occupancyPresentationKind('STALE', 12)).toBe('stale_live');
    expect(occupancyPresentationKind('UNAVAILABLE', 12)).toBe('static');
    expect(occupancyPresentationKind('INVALID', 12)).toBe('invalid');
  });

  it('presents no live count without a number or a freshness', () => {
    expect(occupancyPresentationKind('LIVE', null)).toBe('static');
    expect(occupancyPresentationKind(null, 12)).toBe('static');
  });

  it('agrees with the facility presentation for every freshness', () => {
    for (const freshness of MUNICIPAL_OCCUPANCY_FRESHNESS) {
      for (const availableSpaces of [12, null]) {
        const facility = { freshness, availabilityFreshness: freshness, availableSpaces } as MunicipalFacility;
        expect(occupancyPresentationKind(freshness, availableSpaces)).toBe(
          municipalOccupancyPresentationKind(facility),
        );
      }
    }
  });
});
