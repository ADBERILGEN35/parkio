import { MUNICIPAL_OCCUPANCY_FRESHNESS, type MunicipalFacility } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import { municipalOccupancyPresentationKind } from './municipalOccupancyPresentation';
import { occupancyPresentationKind } from './occupancyPresentationKind';

describe('occupancyPresentationKind (#679 review)', () => {
  it('classifies every freshness the server sends', () => {
    expect(occupancyPresentationKind({ freshness: 'LIVE', availableSpaces: 12 })).toBe('live');
    expect(occupancyPresentationKind({ freshness: 'AGING', availableSpaces: 12 })).toBe('aging');
    expect(occupancyPresentationKind({ freshness: 'STALE', availableSpaces: 12 })).toBe('stale_live');
    expect(occupancyPresentationKind({ freshness: 'UNAVAILABLE', availableSpaces: 12 })).toBe('static');
    expect(occupancyPresentationKind({ freshness: 'INVALID', availableSpaces: 12 })).toBe('invalid');
  });

  it('presents no live count without a number or a freshness', () => {
    expect(occupancyPresentationKind({ freshness: 'LIVE', availableSpaces: null })).toBe('static');
    expect(occupancyPresentationKind({ freshness: null, availableSpaces: 12 })).toBe('static');
    expect(occupancyPresentationKind(null)).toBe('static');
  });

  it('agrees with the facility presentation for every freshness', () => {
    for (const freshness of MUNICIPAL_OCCUPANCY_FRESHNESS) {
      for (const availableSpaces of [12, null]) {
        const facility = { freshness, availabilityFreshness: freshness, availableSpaces } as MunicipalFacility;
        expect(occupancyPresentationKind({ freshness, availableSpaces })).toBe(
          municipalOccupancyPresentationKind(facility),
        );
      }
    }
  });
});

/**
 * A recommendation candidate carries the facility's class and its `lastUpdatedAt` as
 * `observationTimestamp` (parking-service `ParkingCandidateMapper`), so it ages like the
 * facility on the map (#669).
 */
describe('occupancyPresentationKind ages a cached answer like a facility (#669)', () => {
  const OBSERVED_AT = '2026-11-30T10:00:00Z';
  const OBSERVED_MS = Date.parse(OBSERVED_AT);
  const live = { freshness: 'LIVE', availableSpaces: 12, observationTimestamp: OBSERVED_AT } as const;
  // Synced clocks: the answer arrived as the reading was observed.
  const at = (elapsedMs: number) => ({ nowMs: OBSERVED_MS + elapsedMs, receivedAtMs: OBSERVED_MS });

  it('keeps a fresh answer live', () => {
    expect(occupancyPresentationKind(live, at(60_000))).toBe('live');
  });

  it('reads aging past the aging bound, and stale past the freshness bound', () => {
    expect(occupancyPresentationKind(live, at(6 * 60_000))).toBe('aging');
    expect(occupancyPresentationKind(live, at(16 * 60_000))).toBe('stale_live');
    expect(occupancyPresentationKind({ ...live, freshness: 'AGING' }, at(16 * 60_000))).toBe('stale_live');
  });

  it('keeps an answer the server just called live, live on a device clock 20 min ahead', () => {
    const receivedAtMs = OBSERVED_MS + 21 * 60_000;
    expect(occupancyPresentationKind(live, { nowMs: receivedAtMs, receivedAtMs })).toBe('live');
  });

  it('does not present a live count whose age is unknown', () => {
    expect(occupancyPresentationKind({ ...live, observationTimestamp: null }, at(60_000))).toBe('stale_live');
  });

  it("returns the server's class without a clock", () => {
    expect(occupancyPresentationKind(live)).toBe('live');
  });

  it('matches the facility it came from at every age', () => {
    const facility = {
      freshness: 'LIVE',
      availabilityFreshness: null,
      availableSpaces: 12,
      lastUpdatedAt: OBSERVED_AT,
      availabilityObservationTimestamp: null,
    } as unknown as MunicipalFacility;
    for (const minutes of [0, 4, 5, 6, 14, 15, 16, 60]) {
      const clock = at(minutes * 60_000);
      expect(occupancyPresentationKind(live, clock)).toBe(municipalOccupancyPresentationKind(facility, clock));
    }
  });
});
