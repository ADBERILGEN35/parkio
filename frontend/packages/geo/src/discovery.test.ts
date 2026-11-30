import { describe, expect, it } from 'vitest';
import type { ParkingStatus, PublicSpot } from '@parkio/types';
import {
  availableSorts,
  availableStatuses,
  defaultSort,
  EMPTY_FILTERS,
  filterSpots,
  hasActiveFilters,
  sortSpots,
  withDistance,
  withoutExpiredSpots,
} from './discovery';

function spot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  return {
    id: overrides.id ?? 'id-1',
    mediaId: 'm-1',
    latitude: 38.4237,
    longitude: 27.1428,
    addressText: null,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['ANY'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2026-07-01T00:00:00Z',
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-10T00:00:00Z',
    ...overrides,
  };
}

describe('withDistance', () => {
  it('computes distance from center', () => {
    const [s] = withDistance([spot({ latitude: 38.4327, longitude: 27.1428 })], {
      lat: 38.4237,
      lng: 27.1428,
    });
    expect(s.distanceMeters).not.toBeNull();
    expect(s.distanceMeters as number).toBeGreaterThan(950);
  });

  it('returns null distance with no center', () => {
    const [s] = withDistance([spot()], null);
    expect(s.distanceMeters).toBeNull();
  });
});

describe('filterSpots', () => {
  const spots = [
    spot({ id: 'a', status: 'ACTIVE', legalStatus: 'LEGAL' }),
    spot({ id: 'b', status: 'FILLED', legalStatus: 'UNCERTAIN' }),
    spot({ id: 'c', status: 'VERIFIED', legalStatus: 'LEGAL' }),
  ];

  it('returns all when no filters', () => {
    expect(filterSpots(spots, EMPTY_FILTERS)).toHaveLength(3);
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
  });

  it('filters by status', () => {
    const out = filterSpots(spots, { statuses: ['VERIFIED'], legalOnly: false });
    expect(out.map((s) => s.id)).toEqual(['c']);
  });

  it('filters legal only', () => {
    const out = filterSpots(spots, { statuses: [], legalOnly: true });
    expect(out.map((s) => s.id)).toEqual(['a', 'c']);
  });
});

describe('sortSpots', () => {
  it('sorts nearest with null distances last', () => {
    const withDist = [
      { ...spot({ id: 'far' }), distanceMeters: 900 },
      { ...spot({ id: 'none' }), distanceMeters: null },
      { ...spot({ id: 'near' }), distanceMeters: 100 },
    ];
    expect(sortSpots(withDist, 'nearest').map((s) => s.id)).toEqual(['near', 'far', 'none']);
  });

  it('sorts newest by createdAt desc', () => {
    const list = [
      { ...spot({ id: 'old', createdAt: '2026-06-01T00:00:00Z' }), distanceMeters: null },
      { ...spot({ id: 'new', createdAt: '2026-06-20T00:00:00Z' }), distanceMeters: null },
    ];
    expect(sortSpots(list, 'newest').map((s) => s.id)).toEqual(['new', 'old']);
  });
});

describe('sort availability + defaults', () => {
  it('offers nearest only with a center', () => {
    expect(availableSorts(true)).toContain('nearest');
    expect(availableSorts(false)).not.toContain('nearest');
    expect(defaultSort(true)).toBe('nearest');
    expect(defaultSort(false)).toBe('newest');
  });
});

describe('availableStatuses', () => {
  it('returns present statuses in canonical order', () => {
    const spots = [spot({ status: 'FILLED' }), spot({ status: 'ACTIVE' }), spot({ status: 'VERIFIED' })];
    expect(availableStatuses(spots)).toEqual<ParkingStatus[]>(['ACTIVE', 'VERIFIED', 'FILLED']);
  });
});

describe('withoutExpiredSpots (#669)', () => {
  const RECEIVED_MS = Date.parse('2026-11-30T10:00:00Z');
  const spotExpiringAt = (id: string, expiresAt: string | null) =>
    ({ id, expiresAt }) as { id: string; expiresAt: string | null };
  const clock = (nowIso: string) => ({ nowMs: Date.parse(nowIso), receivedAtMs: RECEIVED_MS });

  it('drops spots that expired after the response arrived', () => {
    const spots = [
      spotExpiringAt('expired', '2026-11-30T10:03:00Z'),
      spotExpiringAt('now', '2026-11-30T10:05:00Z'),
      spotExpiringAt('future', '2026-11-30T10:09:00Z'),
    ];
    expect(withoutExpiredSpots(spots, clock('2026-11-30T10:05:00Z')).map((s) => s.id)).toEqual([
      'future',
    ]);
  });

  it('keeps a spot the device thinks had expired before the server returned it', () => {
    // The server only returns spots that are still valid by its own clock, so a device that
    // disagrees on receipt is ahead: the spot stays until the next refresh decides.
    const spots = [spotExpiringAt('device-ahead', '2026-11-30T09:58:00Z')];
    expect(withoutExpiredSpots(spots, clock('2026-11-30T10:05:00Z'))).toBe(spots);
  });

  it('keeps spots without a usable expiry', () => {
    const spots = [spotExpiringAt('none', null), spotExpiringAt('garbled', 'soon')];
    expect(withoutExpiredSpots(spots, clock('2026-11-30T10:05:00Z'))).toBe(spots);
  });

  it('returns the same array when nothing expired', () => {
    const spots = [spotExpiringAt('future', '2026-11-30T10:09:00Z')];
    expect(withoutExpiredSpots(spots, clock('2026-11-30T10:05:00Z'))).toBe(spots);
  });
});
