import { IZELMAN_ROADSIDE_SOURCE_LABEL, type RoadsideSegment } from '@parkio/types';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hasFacilityPage,
  isIzelmanRoadsideFacility,
  rememberRoadsidePublished,
  resetRoadsidePublicationForTests,
  roadsidePublication,
  roadsideRequestAllowed,
  toMunicipalFacilityFromRoadside,
} from './roadsideInventory';

const sample: RoadsideSegment = {
  id: '11111111-1111-1111-1111-111111111111',
  displayName: 'Konak roadside sample',
  district: 'Konak',
  neighborhood: 'Alsancak',
  address: 'Atatürk Cad.',
  latitude: 38.438,
  longitude: 27.142,
  capacityTotal: 18,
  availableSpaces: 4,
  sourceAgeClassification: 'HISTORICAL',
  attribution: 'Izmir Metropolitan Municipality / IZELMAN A.S.',
  legalStatusUnknown: true,
  updatedAt: '2022-11-25T00:00:00Z',
};

describe('roadsideInventory', () => {
  it('projects roadside onto municipal shape with unknown access and unavailable occupancy', () => {
    const facility = toMunicipalFacilityFromRoadside(sample);
    expect(facility.id).toBe(sample.id);
    expect(facility.facilityType).toBe('ON_STREET');
    expect(facility.sourceLabel).toBe(IZELMAN_ROADSIDE_SOURCE_LABEL);
    expect(facility.accessClassification).toBe('UNKNOWN');
    expect(facility.availabilityFreshness).toBe('UNAVAILABLE');
    expect(facility.availableSpaces).toBeNull();
    expect(facility.freshness).toBe('UNAVAILABLE');
    expect(isIzelmanRoadsideFacility(facility)).toBe(true);
  });

  it('carries the day of the list, and never the time of an import as a reading of the street (DQ-4)', () => {
    const facility = toMunicipalFacilityFromRoadside({ ...sample, sourceListDate: '2022-11-25' });
    expect(facility.sourceListDate).toBe('2022-11-25');
    expect(facility.lastUpdatedAt).toBeNull();
    expect(facility.availabilityObservationTimestamp).toBeNull();
  });

  it.each([
    ['a car park', 'Izmir Buyuksehir Belediyesi / IZUM', undefined, true],
    ['a street whose server dates its list', IZELMAN_ROADSIDE_SOURCE_LABEL, '2022-11-25', true],
    ['a street of a list without a date', IZELMAN_ROADSIDE_SOURCE_LABEL, null, true],
    ['a street of an older server', IZELMAN_ROADSIDE_SOURCE_LABEL, undefined, false],
  ])('knows whether the server has a page for %s (PG-23)', (_, sourceLabel, sourceListDate, has) => {
    expect(hasFacilityPage({ sourceLabel, sourceListDate })).toBe(has);
  });

  it('carries the hours of the street (question a)', () => {
    const hours = { openingHours: { opens: '08:00', closes: '19:00' }, openAroundTheClock: false };
    expect(toMunicipalFacilityFromRoadside({ ...sample, ...hours })).toMatchObject(hours);
  });
});

describe('roadside publication of this tab', () => {
  afterEach(() => resetRoadsidePublicationForTests());

  it('waits before any facilities answer, so no roadside request leaves first', () => {
    expect(roadsidePublication()).toBe('unknown');
    expect(roadsideRequestAllowed('unknown')).toBe(false);
  });

  it('follows the last answer and keeps a yes or no for a reload of the tab', () => {
    rememberRoadsidePublished(false);
    expect(roadsidePublication()).toBe(false);
    expect(roadsideRequestAllowed(false)).toBe(false);
    expect(sessionStorage.getItem('parkio.roadsidePublished')).toBe('false');

    rememberRoadsidePublished(true);
    expect(roadsidePublication()).toBe(true);
    expect(roadsideRequestAllowed(true)).toBe(true);
    expect(sessionStorage.getItem('parkio.roadsidePublished')).toBe('true');
  });

  it('asks as before when the answer carries no flag, and stores nothing for it', () => {
    rememberRoadsidePublished(null);
    expect(roadsidePublication()).toBe('absent');
    expect(roadsideRequestAllowed('absent')).toBe(true);
    expect(sessionStorage.getItem('parkio.roadsidePublished')).toBeNull();
  });

  it('reads a yes or no an earlier page of the tab stored', () => {
    sessionStorage.setItem('parkio.roadsidePublished', 'false');
    expect(roadsidePublication()).toBe(false);
  });
});
