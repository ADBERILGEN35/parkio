import type { MunicipalFacility } from '@parkio/types';
import {
  buildMunicipalFacilityDetailFields,
  parseFacilityRouteId,
  parseOptionalDistanceMeters,
} from '../municipalFacilityDetailFields';

function makeFacility(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
  return {
    id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
    displayName: 'Konak Otopark',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Konak, İzmir',
    latitude: 38.4237,
    longitude: 27.1428,
    capacityTotal: 120,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'OpenStreetMap',
    lastUpdatedAt: '2026-08-05T12:00:00Z',
    contributingSourceKeys: ['osm-geofabrik-turkey'],
    selectedFieldProvenanceSummary: {
      ATTRIBUTION: 'osm-geofabrik-turkey',
      COORDINATES: 'osm-geofabrik-turkey',
    },
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: 'UNAVAILABLE',
    availabilityObservationTimestamp: null,
    ...overrides,
  };
}

describe('municipalFacilityDetailFields', () => {
  it('parses route id and distance safely', () => {
    expect(parseFacilityRouteId('  abc  ')).toBe('abc');
    expect(parseFacilityRouteId('')).toBe('');
    expect(parseFacilityRouteId(['x'])).toBe('');
    expect(parseOptionalDistanceMeters('250')).toBe(250);
    expect(parseOptionalDistanceMeters('-1')).toBeNull();
    expect(parseOptionalDistanceMeters('nope')).toBeNull();
  });

  it('builds live İZUM metrics including valid zero available', () => {
    const fields = buildMunicipalFacilityDetailFields(
      makeFacility({
        availableSpaces: 0,
        occupiedSpaces: 59,
        capacityTotal: 59,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        contributingSourceKeys: ['izmir-izum-otoparklar'],
      }),
      { unnamedLabel: 'Belediye otoparkı', distanceMeters: 120 },
    );
    expect(fields.showLiveMetrics).toBe(true);
    expect(fields.availableSpaces).toBe(0);
    expect(fields.occupiedSpaces).toBe(59);
    expect(fields.capacityTotal).toBe(59);
    expect(fields.sourceLine).toContain('İZUM');
    expect(fields.distanceMeters).toBe(120);
    expect(JSON.stringify(fields)).not.toContain('izmir-izum');
    expect(JSON.stringify(fields)).not.toContain('osm-geofabrik');
  });

  it('hides stale numeric occupancy and keeps stale_live distinct from static', () => {
    const stale = buildMunicipalFacilityDetailFields(
      makeFacility({
        availableSpaces: null,
        capacityTotal: 59,
        freshness: 'STALE',
        availabilityFreshness: 'STALE',
        contributingSourceKeys: ['izmir-izum-otoparklar'],
      }),
      { unnamedLabel: 'Belediye otoparkı' },
    );
    expect(stale.occupancyKind).toBe('stale_live');
    expect(stale.showLiveMetrics).toBe(false);
    expect(stale.availableSpaces).toBeNull();
    // DQ-8: how many places a car park has does not age with the count of the free ones.
    expect(stale.capacityTotal).toBe(59);

    const osm = buildMunicipalFacilityDetailFields(makeFacility(), {
      unnamedLabel: 'Belediye otoparkı',
    });
    expect(osm.occupancyKind).toBe('static');
    expect(osm.showLiveMetrics).toBe(false);
  });

  it('hides unknown type, blank operator/address, and duplicate operator', () => {
    const hidden = buildMunicipalFacilityDetailFields(
      makeFacility({
        facilityType: 'UNKNOWN',
        operatorName: '  ',
        addressText: null,
        displayName: '  ',
      }),
      { unnamedLabel: 'Belediye otoparkı' },
    );
    expect(hidden.facilityTypeKey).toBeNull();
    expect(hidden.operatorName).toBeNull();
    expect(hidden.addressText).toBeNull();
    expect(hidden.title).toBe('Belediye otoparkı');
    expect(hidden.showFacilityInfoSection).toBe(false);

    const duplicateOperator = buildMunicipalFacilityDetailFields(
      makeFacility({
        operatorName: 'OpenStreetMap',
        facilityType: 'UNKNOWN',
      }),
      { unnamedLabel: 'Belediye otoparkı' },
    );
    expect(duplicateOperator.operatorName).toBeNull();
    expect(duplicateOperator.showFacilityInfoSection).toBe(false);
  });

  it('does not expose coordinates as display text fields', () => {
    const fields = buildMunicipalFacilityDetailFields(makeFacility(), {
      unnamedLabel: 'Belediye otoparkı',
    });
    expect(fields.canOpenInMaps).toBe(true);
    expect(fields.latitude).toBe(38.4237);
    // Coordinates are bridge-only internals — never rendered as labels in UI tests.
    expect(fields.addressText).not.toContain('38.4237');
  });
});

describe('buildMunicipalFacilityDetailFields ages cached live occupancy (#669)', () => {
  const OBSERVED_AT = '2026-11-30T10:00:00Z';
  const OBSERVED_MS = Date.parse(OBSERVED_AT);
  const live = makeFacility({
    availableSpaces: 45,
    occupiedSpaces: 55,
    capacityTotal: 100,
    freshness: 'LIVE',
    availabilityFreshness: 'LIVE',
    availabilitySource: 'istanbul-ispark-parks',
    contributingSourceKeys: ['istanbul-ispark-parks'],
    sourceLabel: 'Istanbul Buyuksehir Belediyesi / ISPARK',
    lastUpdatedAt: OBSERVED_AT,
    availabilityObservationTimestamp: OBSERVED_AT,
  });

  it('hides live metrics once the reading is older than the freshness bound', () => {
    const fresh = buildMunicipalFacilityDetailFields(live, {
      unnamedLabel: 'Belediye otoparkı',
      clock: { nowMs: OBSERVED_MS + 60_000, receivedAtMs: OBSERVED_MS },
    });
    expect(fresh.occupancyKind).toBe('live');
    expect(fresh.showLiveMetrics).toBe(true);
    expect(fresh.availableSpaces).toBe(45);

    const aged = buildMunicipalFacilityDetailFields(live, {
      unnamedLabel: 'Belediye otoparkı',
      clock: { nowMs: OBSERVED_MS + 16 * 60_000, receivedAtMs: OBSERVED_MS },
    });
    expect(aged.occupancyKind).toBe('stale_live');
    expect(aged.showLiveMetrics).toBe(false);
    expect(aged.availableSpaces).toBeNull();
    expect(aged.lastUpdatedAt).toBe(OBSERVED_AT);
  });
});
