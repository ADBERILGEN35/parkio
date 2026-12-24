import type { MunicipalFacility } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import {
  MUNICIPAL_LIVE_AGING_AFTER_MS,
  MUNICIPAL_LIVE_STALE_AFTER_MS,
  municipalAvailabilityCopyKey,
  municipalClosedNow,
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
  // Frozen clocks: every case passes the device time now and the device time the response
  // arrived (TanStack's dataUpdatedAt), relative to one observation stamped by the server.
  const OBSERVED_AT = '2026-11-30T10:00:00Z';
  const OBSERVED_MS = Date.parse(OBSERVED_AT);
  const SECOND = 1_000;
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

  /** Synced clocks: the response arrived as the reading was observed. */
  const synced = (elapsedMs: number) => ({
    nowMs: OBSERVED_MS + elapsedMs,
    receivedAtMs: OBSERVED_MS,
  });

  it('mirrors the server bounds of the live sources (aging 300 s, stale 900 s)', () => {
    expect(MUNICIPAL_LIVE_AGING_AFTER_MS).toBe(300_000);
    expect(MUNICIPAL_LIVE_STALE_AFTER_MS).toBe(900_000);
  });

  describe('with synced clocks', () => {
    it('keeps a fresh observation live', () => {
      expect(municipalOccupancyPresentationKind(live(), synced(4 * MINUTE))).toBe('live');
    });

    it('ages a live observation once it is older than the aging bound', () => {
      expect(municipalOccupancyPresentationKind(live(), synced(5 * MINUTE))).toBe('aging');
    });

    it('downgrades a cached live answer to stale once it is older than the freshness bound', () => {
      const kind = municipalOccupancyPresentationKind(live(), synced(15 * MINUTE));
      expect(kind).toBe('stale_live');
      expect(municipalAvailabilityCopyKey(kind)).toBe('availabilityStaleLive');
      expect(municipalFreshnessCopyKey(kind)).toBe('staleLive');
    });

    it('downgrades a cached aging answer to stale as well', () => {
      const aging = live({
        freshness: 'AGING',
        availabilityFreshness: 'AGING',
        lastUpdatedAt: '2026-11-30T09:54:00Z',
        availabilityObservationTimestamp: '2026-11-30T09:54:00Z',
      });
      expect(municipalOccupancyPresentationKind(aging, synced(0))).toBe('aging');
      expect(municipalOccupancyPresentationKind(aging, synced(9 * MINUTE))).toBe('stale_live');
    });

    it('reports the observation age', () => {
      expect(municipalObservationAgeMs(live(), synced(7 * MINUTE))).toBe(7 * MINUTE);
    });
  });

  describe('with the device clock 20 minutes ahead of the server', () => {
    // Observed 10:00 and answered LIVE at 10:01 server time; the device read 10:21 on receipt.
    const receivedAtMs = OBSERVED_MS + 21 * MINUTE;
    const ahead = (elapsedMs: number) => ({ nowMs: receivedAtMs + elapsedMs, receivedAtMs });

    it('keeps a reading the server just called live, live on first paint', () => {
      expect(municipalOccupancyPresentationKind(live(), ahead(0))).toBe('live');
      expect(municipalObservationAgeMs(live(), ahead(0))).toBeLessThan(MUNICIPAL_LIVE_AGING_AFTER_MS);
    });

    it('goes stale at most one class width early', () => {
      // True age 11 min at receipt + 10 min; it cannot be stale before 10 min have elapsed.
      expect(municipalOccupancyPresentationKind(live(), ahead(10 * MINUTE))).toBe('aging');
      expect(municipalOccupancyPresentationKind(live(), ahead(10 * MINUTE + SECOND))).toBe(
        'stale_live',
      );
    });
  });

  describe('with the device clock 20 minutes behind the server', () => {
    // Observed 10:00 and answered LIVE at 10:01 server time; the device read 09:41 on receipt.
    const receivedAtMs = OBSERVED_MS - 19 * MINUTE;
    const behind = (elapsedMs: number) => ({ nowMs: receivedAtMs + elapsedMs, receivedAtMs });

    it('still ages on the time elapsed since the response', () => {
      expect(municipalOccupancyPresentationKind(live(), behind(0))).toBe('live');
      expect(municipalOccupancyPresentationKind(live(), behind(5 * MINUTE))).toBe('aging');
      expect(municipalOccupancyPresentationKind(live(), behind(14 * MINUTE))).toBe('aging');
      expect(municipalOccupancyPresentationKind(live(), behind(15 * MINUTE))).toBe('stale_live');
    });

    it('never reports a negative age', () => {
      expect(municipalObservationAgeMs(live(), behind(0))).toBe(0);
      expect(municipalObservationAgeMs(live(), behind(3 * MINUTE))).toBe(3 * MINUTE);
    });
  });

  describe('a car park that the city calls closed (DQ-1)', () => {
    const closed = live({
      openState: 'CLOSED',
      availableSpaces: null,
      freshness: 'UNAVAILABLE',
      availabilityFreshness: 'UNAVAILABLE',
    });

    it('is closed as long as the reading holds, and only out of date after that', () => {
      expect(municipalClosedNow(closed)).toBe(true);
      expect(municipalClosedNow(closed, synced(15 * MINUTE - SECOND))).toBe(true);
      expect(municipalOccupancyPresentationKind(closed, synced(15 * MINUTE - SECOND))).toBe('static');
      expect(municipalClosedNow(closed, synced(15 * MINUTE))).toBe(false);
      expect(municipalOccupancyPresentationKind(closed, synced(15 * MINUTE))).toBe('stale_live');
    });

    it.each([
      ['20 minutes ahead', 21 * MINUTE],
      ['20 minutes behind', -19 * MINUTE],
    ])('counts from its receipt on a device clock that is %s', (_, offset) => {
      const receivedAtMs = OBSERVED_MS + offset;
      expect(municipalClosedNow(closed, { nowMs: receivedAtMs + 14 * MINUTE, receivedAtMs })).toBe(true);
      expect(municipalClosedNow(closed, { nowMs: receivedAtMs + 15 * MINUTE, receivedAtMs })).toBe(false);
    });

    it('is not worked out from anything but that word', () => {
      for (const openState of ['OPEN', null, undefined] as const) {
        expect(municipalClosedNow({ ...closed, openState }, synced(MINUTE))).toBe(false);
        expect(municipalOccupancyPresentationKind({ ...closed, openState }, synced(15 * MINUTE))).toBe('static');
      }
    });
  });

  it('never upgrades the server classification', () => {
    const aging = live({ freshness: 'AGING', availabilityFreshness: 'AGING' });
    expect(municipalOccupancyPresentationKind(aging, synced(0))).toBe('aging');
    const stale = live({ availableSpaces: null, freshness: 'STALE', availabilityFreshness: null });
    expect(municipalOccupancyPresentationKind(stale, synced(0))).toBe('stale_live');
  });

  describe('while the receive time is unknown (placeholder data)', () => {
    const unknownReceipt = (ageMs: number) => ({ nowMs: OBSERVED_MS + ageMs, receivedAtMs: 0 });

    it('ages a live answer on the device clock instead of keeping it live', () => {
      expect(municipalOccupancyPresentationKind(live(), unknownReceipt(MINUTE))).toBe('live');
      expect(municipalOccupancyPresentationKind(live(), unknownReceipt(6 * MINUTE))).toBe('aging');
      expect(municipalOccupancyPresentationKind(live(), unknownReceipt(40 * MINUTE))).toBe(
        'stale_live',
      );
    });

    it('never upgrades the server class', () => {
      const aging = live({ freshness: 'AGING', availabilityFreshness: 'AGING' });
      expect(municipalOccupancyPresentationKind(aging, unknownReceipt(MINUTE))).toBe('aging');
      expect(municipalObservationAgeMs(aging, unknownReceipt(MINUTE))).toBe(
        MUNICIPAL_LIVE_AGING_AFTER_MS,
      );
    });
  });

  it('falls back to lastUpdatedAt when the observation timestamp is absent', () => {
    const facilityWithoutObservation = live({ availabilityObservationTimestamp: null });
    expect(
      municipalOccupancyPresentationKind(facilityWithoutObservation, synced(20 * MINUTE)),
    ).toBe('stale_live');
  });

  it('does not present live occupancy whose age cannot be known', () => {
    const undated = live({ lastUpdatedAt: null, availabilityObservationTimestamp: null });
    expect(municipalOccupancyPresentationKind(undated, synced(0))).toBe('stale_live');
    expect(municipalObservationAgeMs(undated, synced(0))).toBeNull();
    const garbled = live({ lastUpdatedAt: 'not-a-date', availabilityObservationTimestamp: null });
    expect(municipalOccupancyPresentationKind(garbled, synced(0))).toBe('stale_live');
  });

  it('leaves static, invalid and unavailable facilities alone', () => {
    expect(municipalOccupancyPresentationKind(facility(), synced(60 * MINUTE))).toBe('static');
    expect(
      municipalOccupancyPresentationKind(
        live({ freshness: 'INVALID', availabilityFreshness: 'INVALID' }),
        synced(60 * MINUTE),
      ),
    ).toBe('invalid');
  });

  it('counts aged facilities in the summary', () => {
    // One response: `a` was 4:59 old and `b` brand new on receipt; both answered LIVE.
    const receivedAtMs = OBSERVED_MS + 5 * MINUTE - SECOND;
    const b = '2026-11-30T10:04:59Z';
    const summary = summarizeMunicipalOccupancy(
      [
        live({ id: 'a' }),
        live({ id: 'b', lastUpdatedAt: b, availabilityObservationTimestamp: b }),
        facility({ id: 'c' }),
      ],
      { nowMs: OBSERVED_MS + 15 * MINUTE, receivedAtMs },
    );
    expect(summary).toEqual({
      total: 3,
      live: 0,
      aging: 1,
      staleLive: 1,
      staticOnly: 1,
      invalid: 0,
    });
  });

  it('keeps the server classification when no clock is passed', () => {
    expect(municipalOccupancyPresentationKind(live())).toBe('live');
  });
});
