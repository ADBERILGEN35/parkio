import type { MunicipalFacility } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import {
  MUNICIPAL_LIVE_AGING_AFTER_MS,
  MUNICIPAL_LIVE_STALE_AFTER_MS,
  municipalAvailabilityCopyKey,
  municipalFreshnessCopyKey,
  municipalObservationAgeMs,
  municipalOccupancyPresentationKind,
  summarizeMunicipalOccupancy,
} from './municipalOccupancyPresentation';

function facility(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
  return {
    id: 'f1',
    displayName: 'Test',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: null,
    latitude: 38.4,
    longitude: 27.1,
    capacityTotal: 100,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution: null,
    sourceLabel: null,
    lastUpdatedAt: null,
    contributingSourceKeys: ['osm-geofabrik-turkey'],
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: 'UNAVAILABLE',
    availabilityObservationTimestamp: null,
    ...overrides,
  };
}

describe('municipalOccupancyPresentation', () => {
  it.each(['istanbul-ispark-parks', 'izmir-izum-otoparklar'])(
    'does not promote stale %s values to live', (source) => {
      expect(municipalOccupancyPresentationKind(facility({
        contributingSourceKeys: [source], availabilitySource: source,
        availableSpaces: 17, freshness: 'STALE', availabilityFreshness: 'STALE',
      }))).toBe('stale_live');
    },
  );

  it.each(['UNAVAILABLE', 'INVALID'] as const)(
    'does not promote numeric values with %s freshness to live', (freshness) => {
      expect(municipalOccupancyPresentationKind(facility({
        contributingSourceKeys: ['istanbul-ispark-parks'], availableSpaces: 0,
        freshness, availabilityFreshness: freshness,
      }))).not.toBe('live');
    },
  );
  it('classifies OSM as static, not broken live feed', () => {
    const kind = municipalOccupancyPresentationKind(facility());
    expect(kind).toBe('static');
    expect(municipalAvailabilityCopyKey(kind)).toBe('availabilityStatic');
    expect(municipalFreshnessCopyKey(kind)).toBe('static');
  });

  it('classifies live İZUM with available spaces as live', () => {
    const kind = municipalOccupancyPresentationKind(
      facility({
        contributingSourceKeys: ['izmir-izum-otoparklar'],
        availableSpaces: 12,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        availabilitySource: 'izmir-izum-otoparklar',
      }),
    );
    expect(kind).toBe('live');
    expect(municipalAvailabilityCopyKey(kind)).toBe('spacesAvailable');
  });

  it('classifies stale İZUM as stale_live distinct from static', () => {
    const kind = municipalOccupancyPresentationKind(
      facility({
        contributingSourceKeys: ['izmir-izum-otoparklar'],
        availableSpaces: null,
        freshness: 'STALE',
        availabilityFreshness: null,
        capacityTotal: 50,
      }),
    );
    expect(kind).toBe('stale_live');
    expect(municipalAvailabilityCopyKey(kind)).toBe('availabilityStaleLive');
    expect(municipalFreshnessCopyKey(kind)).toBe('staleLive');
  });

  it('summarizes live vs static counts', () => {
    const summary = summarizeMunicipalOccupancy([
      facility(),
      facility({
        id: 'f2',
        contributingSourceKeys: ['izmir-izum-otoparklar'],
        availableSpaces: 3,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
      }),
      facility({
        id: 'f3',
        contributingSourceKeys: ['izmir-izum-otoparklar'],
        freshness: 'STALE',
        availabilityFreshness: null,
      }),
    ]);
    expect(summary).toEqual({
      total: 3,
      live: 1,
      aging: 0,
      staleLive: 1,
      staticOnly: 1,
      invalid: 0,
    });
  });
});

describe('client-side aging of cached live occupancy (#669)', () => {
  // Frozen clock: every case passes an explicit `nowMs` relative to one observation.
  const OBSERVED_AT = '2026-11-30T10:00:00Z';
  const OBSERVED_MS = Date.parse(OBSERVED_AT);
  const MINUTE = 60_000;

  function live(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
    return facility({
      contributingSourceKeys: ['istanbul-ispark-parks'],
      availabilitySource: 'istanbul-ispark-parks',
      availableSpaces: 45,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: OBSERVED_AT,
      availabilityObservationTimestamp: OBSERVED_AT,
      ...overrides,
    });
  }

  it('mirrors the server bounds of the live sources (aging 300 s, stale 900 s)', () => {
    expect(MUNICIPAL_LIVE_AGING_AFTER_MS).toBe(300_000);
    expect(MUNICIPAL_LIVE_STALE_AFTER_MS).toBe(900_000);
  });

  it('keeps a fresh observation live', () => {
    expect(municipalOccupancyPresentationKind(live(), OBSERVED_MS + 4 * MINUTE)).toBe('live');
  });

  it('ages a live observation once it is older than the aging bound', () => {
    expect(municipalOccupancyPresentationKind(live(), OBSERVED_MS + 5 * MINUTE)).toBe('aging');
  });

  it('downgrades a cached live answer to stale once it is older than the freshness bound', () => {
    const kind = municipalOccupancyPresentationKind(live(), OBSERVED_MS + 15 * MINUTE);
    expect(kind).toBe('stale_live');
    expect(municipalAvailabilityCopyKey(kind)).toBe('availabilityStaleLive');
    expect(municipalFreshnessCopyKey(kind)).toBe('staleLive');
  });

  it('downgrades a cached aging answer to stale as well', () => {
    const aging = live({ freshness: 'AGING', availabilityFreshness: 'AGING' });
    expect(municipalOccupancyPresentationKind(aging, OBSERVED_MS + 6 * MINUTE)).toBe('aging');
    expect(municipalOccupancyPresentationKind(aging, OBSERVED_MS + 16 * MINUTE)).toBe('stale_live');
  });

  it('never upgrades the server classification', () => {
    const aging = live({ freshness: 'AGING', availabilityFreshness: 'AGING' });
    expect(municipalOccupancyPresentationKind(aging, OBSERVED_MS)).toBe('aging');
    const stale = live({ availableSpaces: null, freshness: 'STALE', availabilityFreshness: null });
    expect(municipalOccupancyPresentationKind(stale, OBSERVED_MS)).toBe('stale_live');
  });

  it('falls back to lastUpdatedAt when the observation timestamp is absent', () => {
    const facilityWithoutObservation = live({ availabilityObservationTimestamp: null });
    expect(
      municipalOccupancyPresentationKind(facilityWithoutObservation, OBSERVED_MS + 20 * MINUTE),
    ).toBe('stale_live');
  });

  it('does not present live occupancy whose age cannot be known', () => {
    const undated = live({ lastUpdatedAt: null, availabilityObservationTimestamp: null });
    expect(municipalOccupancyPresentationKind(undated, OBSERVED_MS)).toBe('stale_live');
    const garbled = live({ lastUpdatedAt: 'not-a-date', availabilityObservationTimestamp: null });
    expect(municipalOccupancyPresentationKind(garbled, OBSERVED_MS)).toBe('stale_live');
  });

  it('treats an observation stamped ahead of the client clock as age zero', () => {
    expect(municipalOccupancyPresentationKind(live(), OBSERVED_MS - 3 * MINUTE)).toBe('live');
    expect(municipalObservationAgeMs(live(), OBSERVED_MS - 3 * MINUTE)).toBe(0);
  });

  it('reports the observation age, or null without a usable timestamp', () => {
    expect(municipalObservationAgeMs(live(), OBSERVED_MS + 7 * MINUTE)).toBe(7 * MINUTE);
    expect(
      municipalObservationAgeMs(
        live({ lastUpdatedAt: null, availabilityObservationTimestamp: null }),
        OBSERVED_MS,
      ),
    ).toBeNull();
  });

  it('leaves static, invalid and unavailable facilities alone', () => {
    const later = OBSERVED_MS + 60 * MINUTE;
    expect(municipalOccupancyPresentationKind(facility(), later)).toBe('static');
    expect(
      municipalOccupancyPresentationKind(
        live({ freshness: 'INVALID', availabilityFreshness: 'INVALID' }),
        later,
      ),
    ).toBe('invalid');
  });

  it('counts aged facilities as stale in the summary', () => {
    const summary = summarizeMunicipalOccupancy(
      [
        live({ id: 'a' }),
        live({
          id: 'b',
          lastUpdatedAt: '2026-11-30T10:14:00Z',
          availabilityObservationTimestamp: '2026-11-30T10:14:00Z',
        }),
        facility({ id: 'c' }),
      ],
      OBSERVED_MS + 16 * MINUTE,
    );
    expect(summary).toEqual({
      total: 3,
      live: 1,
      aging: 0,
      staleLive: 1,
      staticOnly: 1,
      invalid: 0,
    });
  });

  it('keeps the server classification when no clock is passed', () => {
    expect(municipalOccupancyPresentationKind(live())).toBe('live');
  });
});
