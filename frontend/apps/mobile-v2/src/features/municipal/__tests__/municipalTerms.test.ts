import type { MunicipalFacility } from '@parkio/types';
import { translatorFor } from '@/i18n/translate';
import { municipalTermsText } from '../municipalTerms';
import { presentMunicipalFacility } from '../presentMunicipalFacility';

const READ_AT = '2026-12-24T10:00:00Z';
const facility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Konak',
  facilityType: 'OFF_STREET',
  latitude: 38.42,
  longitude: 27.14,
  capacityTotal: 120,
  availableSpaces: null,
  freshness: 'UNAVAILABLE',
  availabilityFreshness: 'UNAVAILABLE',
  lastUpdatedAt: READ_AT,
  contributingSourceKeys: [],
} as unknown as MunicipalFacility;

function said(terms: Partial<MunicipalFacility>, locale: 'tr' | 'en' = 'tr') {
  const clock = { nowMs: Date.parse(READ_AT) + 60_000, receivedAtMs: Date.parse(READ_AT) };
  return municipalTermsText(presentMunicipalFacility({ ...facility, ...terms }, clock).terms, translatorFor(locale));
}

const daily = (opens: string, closes: string) => ({ openingHours: { opens, closes }, openAroundTheClock: false });

/** Product question (a): the hours of a car park and whether it is paid, as the city gives them. */
describe('what the city says about hours and paying', () => {
  it.each([
    ['tr', daily('07:00', '21:00'), 'Her gün 07:00–21:00'],
    ['en', daily('07:00', '21:00'), 'Every day 07:00–21:00'],
    ['tr', daily('07:00', '01:00'), 'Her gün 07:00–01:00'],
    // Midnight is sent in two ways.
    ['tr', daily('06:30', '00:00'), 'Her gün 06:30–24:00'],
    ['tr', daily('06:30', '24:00'), 'Her gün 06:30–24:00'],
    ['tr', { openAroundTheClock: true }, '24 saat açık'],
    ['en', { openAroundTheClock: true }, 'Open 24 hours'],
    ['tr', { openAroundTheClock: false }, null],
  ] as const)('gives the hours, %s %j', (locale, terms, hours) => {
    expect(said(terms, locale).hours).toBe(hours);
  });

  it.each([
    ['tr', { paid: true }, 'Ücretli'],
    ['en', { paid: true }, 'Paid parking'],
    ['tr', { paid: false }, 'Belediyeye göre ücretsiz'],
    ['en', { paid: false }, 'Free, according to the city'],
    ['tr', { firstFreeMinutes: 15 }, 'İlk 15 dakika ücretsiz'],
    ['en', { firstFreeMinutes: 15 }, 'First 15 min free'],
    ['tr', { paid: true, firstFreeMinutes: 15 }, 'Ücretli · İlk 15 dakika ücretsiz'],
    // No free minutes, and nothing said: neither is "free".
    ['tr', { paid: null, firstFreeMinutes: 0 }, null],
  ] as const)('gives the words about paying, %s %j', (locale, terms, price) => {
    expect(said(terms, locale).price).toBe(price);
  });

  it('says nothing with a server that does not send it', () => {
    expect(said({})).toEqual({ hours: null, price: null });
  });

  it('leaves "24 saat açık" out while the city calls the car park closed, but not its hours', () => {
    expect(said({ openState: 'CLOSED', openAroundTheClock: true }).hours).toBeNull();
    expect(said({ openState: 'CLOSED', ...daily('08:00', '22:00') }).hours).toBe('Her gün 08:00–22:00');
  });
});
