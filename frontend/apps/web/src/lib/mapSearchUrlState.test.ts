import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAP_DISCOVERY_URL_STATE,
  serializeMapDiscoveryUrlState,
} from './mapDiscoveryUrlState';
import {
  mapLinkState,
  parseMapSearchUrlState,
  readMapLinkState,
  serializeMapSearchUrlState,
  type MapSearchUrlState,
} from './mapSearchUrlState';
import { EMPTY_FILTERS } from './spotDiscovery';

const NOTHING: MapSearchUrlState = {
  center: null,
  radius: undefined,
  limit: undefined,
  municipalRadiusMeters: 5_000,
  sort: null,
  filters: EMPTY_FILTERS,
  spotId: null,
  facilityId: null,
};

const BORNOVA: MapSearchUrlState = {
  center: { lat: 38.4622, lng: 27.2167, label: 'Bornova' },
  radius: 2_000,
  limit: 40,
  municipalRadiusMeters: 10_000,
  sort: 'newest',
  filters: { statuses: ['ACTIVE', 'VERIFIED'], legalOnly: true },
  spotId: 'spot-7',
  facilityId: null,
};

const parse = (query: string) => parseMapSearchUrlState(new URLSearchParams(query));

describe('map search URL state', () => {
  it('writes nothing for a search around the device position with default settings', () => {
    expect(serializeMapSearchUrlState(new URLSearchParams(), NOTHING).toString()).toBe('');
  });

  it('reads back what it wrote', () => {
    const written = serializeMapSearchUrlState(new URLSearchParams(), BORNOVA);

    expect(written.toString()).toBe(
      'lat=38.4622&lng=27.2167&place=Bornova&radius=2000&limit=40&municipalRadius=10000' +
        '&sort=newest&statuses=ACTIVE%2CVERIFIED&legal=1&spot=spot-7',
    );
    expect(parseMapSearchUrlState(written)).toEqual(BORNOVA);
  });

  it('keeps a selected facility when no spot is selected', () => {
    const state = { ...NOTHING, facilityId: 'fac-9' };
    const written = serializeMapSearchUrlState(new URLSearchParams(), state);

    expect(written.toString()).toBe('facility=fac-9');
    expect(parseMapSearchUrlState(written)).toEqual(state);
    expect(parse('spot=spot-7&facility=fac-9')).toMatchObject({ spotId: 'spot-7', facilityId: null });
  });

  it('takes a centre only when both coordinates are numbers in range', () => {
    expect(parse('lat=38.4&lng=27.1').center).toEqual({ lat: 38.4, lng: 27.1, label: null });
    expect(parse('lat=38.4').center).toBeNull();
    expect(parse('lat=&lng=').center).toBeNull();
    expect(parse('lat=abc&lng=27.1').center).toBeNull();
    expect(parse('lat=95&lng=27.1').center).toBeNull();
    expect(parse('lat=38.4&lng=181').center).toBeNull();
    // A label belongs to a centre and is cut to a length a label can have.
    expect(parse('place=Bornova').center).toBeNull();
    expect(parse(`lat=38.4&lng=27.1&place=${'a'.repeat(300)}`).center?.label).toHaveLength(120);
  });

  it('shows a place label without control and format characters', () => {
    const label = (written: string) =>
      parse(`lat=38.4&lng=27.1&place=${encodeURIComponent(written)}`).center?.label;

    // A right-to-left override, a zero-width space and a bell: none of them is part of a name.
    expect(label('\u202EavonroB\u200B\u0007')).toBe('avonroB');
    expect(label('Bor\u2066no\u2069va ')).toBe('Bornova');
    expect(label('\u202E\u200F')).toBeNull();
    // Cut by characters, so an emoji at the limit is not cut in half.
    expect(label(`${'a'.repeat(119)}\u{1F17F}b`)).toBe(`${'a'.repeat(119)}\u{1F17F}`);

    const state = { ...NOTHING, center: { lat: 38.4, lng: 27.1, label: 'Bor\u202Enova' } };
    expect(serializeMapSearchUrlState(new URLSearchParams(), state).get('place')).toBe('Bornova');
  });

  it('keeps the joiners that some scripts and emoji need in a place label', () => {
    const label = (written: string) =>
      parse(`lat=38.4&lng=27.1&place=${encodeURIComponent(written)}`).center?.label;

    // A non-joiner inside a Persian word and a joiner inside an emoji sequence belong to the name.
    expect(label('\u0645\u06CC\u200C\u062F\u0627\u0646')).toBe('\u0645\u06CC\u200C\u062F\u0627\u0646');
    expect(label('Park \u{1F468}\u200D\u{1F469}')).toBe('Park \u{1F468}\u200D\u{1F469}');
    // The other format characters still go.
    expect(label('Bor\u00ADno\u200Bva')).toBe('Bornova');
  });

  it('drops values the page does not know', () => {
    expect(
      parse(
        'radius=-5&limit=many&municipalRadius=0&sort=cheapest&statuses=ACTIVE,UNKNOWN,active&legal=yes' +
          '&spot=has%20space',
      ),
    ).toEqual({ ...NOTHING, filters: { statuses: ['ACTIVE'], legalOnly: false } });
    expect(parse('municipalRadius=999999').municipalRadiusMeters).toBe(5_000);
    expect(parse('municipalRadius=25000').municipalRadiusMeters).toBe(25_000);
  });

  it('replaces its own entries and leaves the others in their order', () => {
    const current = new URLSearchParams('smartReturn=1&lat=1&lng=2&place=Old&communityLayer=0&spot=old');

    expect(serializeMapSearchUrlState(current, { ...NOTHING, facilityId: 'fac-9' }).toString()).toBe(
      'smartReturn=1&communityLayer=0&facility=fac-9',
    );
  });

  it('settles with the layer and filter state of the same URL after one pass', () => {
    const layers = { ...DEFAULT_MAP_DISCOVERY_URL_STATE, communityLayerVisible: false };
    const write = (from: URLSearchParams) =>
      serializeMapDiscoveryUrlState(serializeMapSearchUrlState(from, BORNOVA), layers);

    const once = write(new URLSearchParams('communityLayer=0&smartReturn=1&spot=old'));

    expect(once.toString()).toMatch(/^smartReturn=1&lat=38\.4622&.*&spot=spot-7&communityLayer=0$/);
    expect(write(once).toString()).toBe(once.toString());
  });
});

describe('map link state', () => {
  it('carries the map query and the distance the map showed', () => {
    expect(readMapLinkState(mapLinkState('?lat=38.4&lng=27.1', 650.4))).toEqual({
      mapSearch: '?lat=38.4&lng=27.1',
      distanceMeters: 650.4,
    });
    expect(mapLinkState('', null)).toEqual({ mapSearch: '', distanceMeters: null });
  });

  it('reads nothing from a history entry of another page', () => {
    const nothing = { mapSearch: '', distanceMeters: null };

    expect(readMapLinkState(undefined)).toEqual(nothing);
    expect(readMapLinkState('?lat=1')).toEqual(nothing);
    expect(readMapLinkState({ mapSearch: '//elsewhere.test/map', distanceMeters: -5 })).toEqual(nothing);
    expect(readMapLinkState({ mapSearch: `?${'a'.repeat(3_000)}`, distanceMeters: Number.NaN })).toEqual(
      nothing,
    );
  });
});
