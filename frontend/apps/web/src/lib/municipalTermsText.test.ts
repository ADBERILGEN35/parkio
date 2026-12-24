import type { MunicipalFacility } from '@parkio/types';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';
import { municipalFeeText, municipalHoursText } from './municipalTermsText';

type Terms = Pick<MunicipalFacility, 'openingHours' | 'openAroundTheClock' | 'paid' | 'firstFreeMinutes'>;

describe.each([
  [
    'tr',
    {
      daily: 'Her gün 07:00–21:00',
      late: 'Her gün 07:00–01:00',
      midnight: 'Her gün 08:00–24:00',
      always: '24 saat açık',
      paid: 'Ücretli',
      free: 'Belediyeye göre ücretsiz',
      first: 'İlk 15 dakika ücretsiz',
    },
  ],
  [
    'en',
    {
      daily: 'Every day 07:00–21:00',
      late: 'Every day 07:00–01:00',
      midnight: 'Every day 08:00–24:00',
      always: 'Open 24 hours',
      paid: 'Paid parking',
      free: 'Free, according to the city',
      first: 'First 15 min free',
    },
  ],
] as const)('the terms of a car park, %s', (locale, says) => {
  beforeEach(() => withLocale(locale));
  const hours = (terms: Terms, closed = false) => municipalHoursText(terms, closed, i18n.getFixedT(locale, 'map'));
  const fee = (terms: Terms) => municipalFeeText(terms, i18n.getFixedT(locale, 'map'));

  it('gives the hours of every day, with midnight as the end of the day', () => {
    expect(hours({ openingHours: { opens: '07:00', closes: '21:00' }, openAroundTheClock: false })).toBe(says.daily);
    expect(hours({ openingHours: { opens: '07:00', closes: '01:00' } })).toBe(says.late);
    expect(hours({ openingHours: { opens: '08:00', closes: '00:00' } })).toBe(says.midnight);
    expect(hours({ openingHours: { opens: '08:00', closes: '24:00' } })).toBe(says.midnight);
  });

  it('does not call a car park open around the clock that is closed now', () => {
    expect(hours({ openingHours: null, openAroundTheClock: true })).toBe(says.always);
    expect(hours({ openingHours: null, openAroundTheClock: true }, true)).toBeNull();
    // The hours say when it opens again.
    expect(hours({ openingHours: { opens: '07:00', closes: '21:00' } }, true)).toBe(says.daily);
  });

  it.each([{}, { openingHours: null, openAroundTheClock: null }, { openAroundTheClock: false }])(
    'says nothing about hours that nobody knows: %j',
    (terms) => {
      expect(hours(terms)).toBeNull();
    },
  );

  it('says whether the city calls it paid or free, and the first free minutes', () => {
    expect(fee({ paid: true })).toBe(says.paid);
    expect(fee({ paid: false, firstFreeMinutes: null })).toBe(says.free);
    expect(fee({ paid: null, firstFreeMinutes: 15 })).toBe(says.first);
    expect(fee({ paid: true, firstFreeMinutes: 15 })).toBe(`${says.paid} · ${says.first}`);
  });

  it.each([{}, { paid: null, firstFreeMinutes: null }, { firstFreeMinutes: 0 }])(
    'does not take silence for free: %j',
    (terms) => {
      expect(fee(terms)).toBeNull();
    },
  );
});
