import { translatorFor } from '@/i18n/translate';
import { en, tr } from '@/i18n/translations';
import {
  formatCountdown,
  formatDateTime,
  formatDistance,
  formatMoment,
  formatRadius,
  formatRelative,
  formatSharedAgo,
  formatShortDuration,
  parseTimeOfDay,
  remainingFraction,
  remainingMs,
} from '../time';
import { formatTerminalSessionDuration } from '@/features/parking/parkingHistoryModel';

describe('formatCountdown', () => {
  it('renders mm:ss with zero padding', () => {
    expect(formatCountdown(7 * 60_000 + 42_000)).toBe('07:42');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-5000)).toBe('00:00');
  });

  it('adds hours above one hour', () => {
    expect(formatCountdown(3_600_000 + 61_000)).toBe('1:01:01');
  });
});

describe('formatMoment', () => {
  // Local times, as the phone shows them: true in every time zone.
  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 6, day, hour, minute).toISOString();
  const now = new Date(2026, 6, 18, 0, 10).getTime();

  it('gives the time for today, and the date with it for any other day', () => {
    expect(formatMoment(at(18, 0, 5), now, 'tr')).toBe('00:05');
    // A quarter of an hour ago, and yesterday.
    expect(formatMoment(at(17, 23, 55), now, 'tr')).toBe(formatDateTime(at(17, 23, 55), 'tr'));
    expect(formatMoment(at(17, 23, 55), now, 'en')).toMatch(/^17\/07\/2026\D+23:55$/);
  });

  it('says nothing for a time it cannot read', () => {
    expect(formatMoment('garbage', now, 'tr')).toBe('');
  });
});

describe('remainingFraction', () => {
  const createdAt = '2026-07-18T10:00:00.000Z';
  const expiresAt = '2026-07-18T10:10:00.000Z';

  it('is 1 at creation and 0 at expiry', () => {
    expect(remainingFraction(createdAt, expiresAt, Date.parse(createdAt))).toBe(1);
    expect(remainingFraction(createdAt, expiresAt, Date.parse(expiresAt))).toBe(0);
  });

  it('is 0.5 at half life and clamps beyond bounds', () => {
    const half = Date.parse(createdAt) + 5 * 60_000;
    expect(remainingFraction(createdAt, expiresAt, half)).toBeCloseTo(0.5);
    expect(remainingFraction(createdAt, expiresAt, Date.parse(expiresAt) + 999)).toBe(0);
  });

  it('fails safe on malformed input', () => {
    expect(remainingFraction('garbage', expiresAt, Date.now())).toBe(0);
    expect(remainingFraction(expiresAt, createdAt, Date.now())).toBe(0);
  });
});

describe('remainingMs', () => {
  it('never goes negative', () => {
    expect(remainingMs('2000-01-01T00:00:00.000Z', Date.now())).toBe(0);
  });
});

describe('formatShortDuration', () => {
  it('formats minutes and hours per locale', () => {
    expect(formatShortDuration(3 * 60_000, 'tr')).toBe('3 dk');
    expect(formatShortDuration(3 * 60_000, 'en')).toBe('3 min');
    expect(formatShortDuration(90 * 60_000, 'tr')).toBe('1 sa 30 dk');
    expect(formatShortDuration(120 * 60_000, 'en')).toBe('2 h');
  });
});

describe('formatRelative', () => {
  const NOW = Date.parse('2026-07-18T12:00:00.000Z');
  const before = (ms: number) => new Date(NOW - ms).toISOString();

  it('says now, how long ago, then the date', () => {
    expect(formatRelative(before(20_000), NOW, 'tr')).toBe('şimdi');
    expect(formatRelative(before(20_000), NOW, 'en')).toBe('now');
    expect(formatRelative(before(5 * 60_000), NOW, 'tr')).toBe('5 dk önce');
    expect(formatRelative(before(90 * 60_000), NOW, 'en')).toBe('1 h 30 min ago');
    expect(formatRelative(before(48 * 3_600_000), NOW, 'tr')).toBe('16.07.2026');
  });
});

// One place for the words of the app: a changed unit in the catalogue changes every duration.
describe('the words of a duration', () => {
  it.each([
    ['tr', tr],
    ['en', en],
  ] as const)('come from the %s catalogue', (locale, table) => {
    const NOW = Date.parse('2026-07-18T12:00:00.000Z');
    const units = [table['common.hourShort'], table['common.minuteShort']];
    expect(formatShortDuration(90 * 60_000, locale)).toBe(`1 ${units[0]} 30 ${units[1]}`);
    expect(formatRelative(new Date(NOW).toISOString(), NOW, locale)).toBe(table['common.justNow']);
    expect(formatRelative(new Date(NOW - 5 * 60_000).toISOString(), NOW, locale)).toBe(
      table['common.timeAgo'].replace('{time}', `5 ${units[1]}`),
    );
    expect(formatTerminalSessionDuration(new Date(NOW - 93_000).toISOString(), new Date(NOW).toISOString(), locale)).toBe(
      `1 ${units[1]} 33 ${table['common.secondShort']}`,
    );
  });
});

describe('formatDistance', () => {
  it('uses meters below 1 km and locale decimal above', () => {
    expect(formatDistance(350, 'tr')).toBe('350 m');
    expect(formatDistance(1200, 'tr')).toBe('1,2 km');
    expect(formatDistance(1200, 'en')).toBe('1.2 km');
    expect(formatDistance(12_400, 'en')).toBe('12 km');
  });
});

// #680: radii (search range, level roadmap, municipal filter) wrote "1.5 km" in Turkish too.
describe('formatRadius', () => {
  it('drops a zero decimal and uses the locale decimal separator', () => {
    expect(formatRadius(300, 'tr')).toBe('300 m');
    expect(formatRadius(1000, 'tr')).toBe('1 km');
    expect(formatRadius(1500, 'tr')).toBe('1,5 km');
    expect(formatRadius(2500, 'tr')).toBe('2,5 km');
    expect(formatRadius(1500, 'en')).toBe('1.5 km');
    expect(formatRadius(1000, 'en')).toBe('1 km');
  });
});

describe('parseTimeOfDay', () => {
  it('accepts HH:mm and HH:mm:ss', () => {
    expect(parseTimeOfDay('18:30')).toEqual({ hours: 18, minutes: 30 });
    expect(parseTimeOfDay('18:30:00')).toEqual({ hours: 18, minutes: 30 });
    expect(parseTimeOfDay('8:05')).toEqual({ hours: 8, minutes: 5 });
  });

  it('rejects invalid values', () => {
    expect(parseTimeOfDay('24:00')).toBeNull();
    expect(parseTimeOfDay('18:61')).toBeNull();
    expect(parseTimeOfDay('nope')).toBeNull();
  });
});

describe('formatSharedAgo', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  const ago = (hours: number, locale: 'tr' | 'en') =>
    formatSharedAgo(new Date(now - hours * 3_600_000).toISOString(), now, locale, translatorFor(locale));

  it('counts in days from a day on', () => {
    expect(ago(23, 'tr')).toBe('23 sa önce paylaşıldı');
    expect(ago(24, 'tr')).toBe('1 gün önce paylaşıldı');
    expect(ago(720.1, 'tr')).toBe('30 gün önce paylaşıldı');
    expect(ago(24, 'en')).toBe('Shared 1 day ago');
    expect(ago(720.1, 'en')).toBe('Shared 30 days ago');
  });
});
