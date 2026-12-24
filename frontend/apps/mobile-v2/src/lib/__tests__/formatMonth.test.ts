import { formatMonth } from '../time';

describe('formatMonth', () => {
  it.each([
    ['2022-11-25', 'tr', 'Kasım 2022'],
    ['2022-11-25', 'en', 'November 2022'],
    // The first of a month belongs to it in every time zone.
    ['2022-12-01', 'tr', 'Aralık 2022'],
    ['soon', 'tr', ''],
    ['2022-13-01', 'tr', ''],
  ] as const)('writes the month of %s in %s', (day, locale, month) => {
    expect(formatMonth(day, locale)).toBe(month);
  });
});
