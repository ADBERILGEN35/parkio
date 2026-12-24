import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { withLocale } from '@/test/utils';
import { municipalOccupancyText } from './municipalOccupancyText';

type Args = Parameters<typeof municipalOccupancyText>;

const observedAt = '2026-12-22T10:00:00Z';
const observedMs = Date.parse(observedAt);
const live = makeMunicipalFacility({
  availableSpaces: 57,
  capacityTotal: 200,
  freshness: 'LIVE',
  availabilityFreshness: 'LIVE',
  lastUpdatedAt: observedAt,
  availabilityObservationTimestamp: observedAt,
});
/** The answer arrived as the reading was made; the page has been open for `minutes` since. */
const after = (minutes: number) => ({ nowMs: observedMs + minutes * 60_000, receivedAtMs: observedMs });

describe('municipalOccupancyText', () => {
  // The shared setup puts English back after each test.
  beforeEach(() => withLocale('tr'));
  const text = (facility: Args[0], clock: Args[1]) =>
    municipalOccupancyText(facility, clock, i18n.getFixedT('tr', 'map'));

  it('gives the free places of a live reading', () => {
    expect(text(live, after(1))).toEqual({ kind: 'live', full: false, text: '57 boş / 200 kapasite', short: '57' });
    expect(text({ ...live, capacityTotal: null }, after(1)).text).toBe('57 boş');
  });

  it("groups large numbers as the app's language does (LK-17)", () => {
    const large = { ...live, availableSpaces: 1018, capacityTotal: 1240 };
    expect(text(large, after(1))).toMatchObject({ text: '1.018 boş / 1.240 kapasite', short: '1.018' });
    expect(text({ ...large, capacityTotal: null }, after(1)).text).toBe('1.018 boş');
    expect(text({ ...large, availableSpaces: 0 }, after(1)).text).toBe('Dolu · 1.240 kapasite');
  });

  it('calls a car park without a free place full', () => {
    const full = { ...live, availableSpaces: 0, capacityTotal: 60 };
    expect(text(full, after(1))).toEqual({ kind: 'live', full: true, text: 'Dolu · 60 kapasite', short: 'Dolu' });
    expect(text({ ...full, capacityTotal: null }, after(1)).text).toBe('Dolu');
  });

  it('marks an ageing reading as older, in both forms', () => {
    expect(text(live, after(7))).toEqual({
      kind: 'aging',
      full: false,
      text: '57 boş / 200 kapasite · 7 dk. önce',
      short: '~57',
    });
    expect(text({ ...live, availableSpaces: 0 }, after(7))).toMatchObject({ full: true, short: '~Dolu' });
    // Without a clock there is no age to give: the server's class says it.
    expect(text({ ...live, availabilityFreshness: 'AGING' }, undefined).text).toBe(
      '57 boş / 200 kapasite · Canlı doluluk (eskiyor)',
    );
  });

  it('gives no number once the reading is out of date', () => {
    const stale = { kind: 'stale_live', full: false, text: 'Doluluk güncel değil', short: null };
    expect(text(live, after(16))).toEqual(stale);
    expect(text({ ...live, availableSpaces: 0 }, after(16))).toEqual(stale);
    expect(text({ ...live, availabilityFreshness: 'STALE' }, after(0))).toEqual(stale);
  });

  it('calls a car park closed while the reading that says so holds (DQ-1)', () => {
    const closed = {
      ...live,
      openState: 'CLOSED' as const,
      availableSpaces: null,
      availabilityFreshness: 'UNAVAILABLE' as const,
    };
    expect(text(closed, after(1))).toMatchObject({ closed: true, full: false, text: 'Şu anda kapalı', short: null });
    expect(text({ ...closed, facilityType: 'ON_STREET' }, after(1)).text).toBe('Şu anda hizmet vermiyor');
    expect(text(closed, after(16)).text).toBe('Doluluk güncel değil');
  });

  it('says that an unknown occupancy is unknown, whatever number came with it', () => {
    for (const availabilityFreshness of ['UNAVAILABLE', 'INVALID'] as const) {
      expect(text({ ...live, availabilityFreshness }, after(0))).toMatchObject({
        full: false,
        text: 'Doluluk bilinmiyor',
        short: null,
      });
    }
  });
});
