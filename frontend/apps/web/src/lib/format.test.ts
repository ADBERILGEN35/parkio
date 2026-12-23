import { SPOT_VEHICLE_TYPES } from '@parkio/types';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { enumLabel, formatFileSize, formatInstant, formatInstantWithSeconds, formatRemaining, humanizeEnum, vehicleFitCaption } from './format';

describe('enumLabel', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('returns a known enum translation from the default enums group', () => {
    const label = enumLabel('SEDAN', i18n.t.bind(i18n));
    expect(label).toBe('Sedan');
  });

  it('resolves values from a named group', () => {
    expect(enumLabel('STREET_PARKING', i18n.t.bind(i18n), ['parkingContext'])).toBe(
      'Street parking',
    );
    expect(enumLabel('ACTIVE', i18n.t.bind(i18n), ['spotStatus'])).toBe('Active');
    expect(enumLabel('fresh', i18n.t.bind(i18n), ['freshness'])).toBe('Fresh');
  });

  it('falls back to unknownEnum for unknown values when localized', () => {
    expect(enumLabel('TOTALLY_FAKE_ENUM', i18n.t.bind(i18n))).toBe('Unknown');
  });

  it('humanizeEnum still produces English title case as a last-resort helper', () => {
    expect(humanizeEnum('STREET_PARKING')).toBe('Street parking');
  });
});

describe('enumLabel Turkish', () => {
  it('prefers localized unknown over English humanize', async () => {
    await i18n.changeLanguage('tr');
    expect(enumLabel('TOTALLY_FAKE_ENUM', i18n.t.bind(i18n))).toBe('Bilinmiyor');
    expect(enumLabel('ACTIVE', i18n.t.bind(i18n), ['spotStatus'])).toBe('Aktif');
    expect(enumLabel('FILLED', i18n.t.bind(i18n), ['spotStatus'])).toBe('Dolu');
    expect(enumLabel('fresh', i18n.t.bind(i18n), ['freshness'])).toBe('Yeni');
    await i18n.changeLanguage('en');
  });
});

describe('formatInstant (LK-16)', () => {
  // Local time, so that the test does not depend on the machine's time zone.
  const instant = new Date(2026, 11, 23, 14, 18, 52).toISOString();
  /** ICU separates "2:18" and "PM" with a narrow no-break space in some versions. */
  const plain = (text: string) => text.replace(/\s/g, ' ');

  it('shows a time without seconds in both languages', () => {
    expect(plain(formatInstant(instant, 'tr'))).toBe('23 Ara 2026 14:18');
    expect(plain(formatInstant(instant, 'en'))).toBe('Dec 23, 2026, 2:18 PM');
  });

  it('shows the seconds where the order within a minute matters', () => {
    expect(plain(formatInstantWithSeconds(instant, 'tr'))).toBe('23 Ara 2026 14:18:52');
    expect(plain(formatInstantWithSeconds(instant, 'en'))).toBe('Dec 23, 2026, 2:18:52 PM');
  });

  it('keeps a value that is no instant', () => {
    expect(formatInstant('soon')).toBe('soon');
    expect(formatInstantWithSeconds('soon')).toBe('soon');
  });
});

describe('vehicleFitCaption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('captions the sizes that have another name, and logs no missing key for the ones that have none', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const captions = Object.fromEntries(
      SPOT_VEHICLE_TYPES.map((type) => [type, vehicleFitCaption(type, i18n.t.bind(i18n))]),
    );

    expect(captions).toMatchObject({ HATCHBACK: 'Small car', ANY: 'Trucks included' });
    expect(captions.SEDAN).toBeUndefined();
    expect(captions.MOTORCYCLE).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('formatFileSize', () => {
  it("writes the size with the app language's decimal mark", () => {
    expect(formatFileSize(1_572_864, 'tr')).toBe('1,5 MB');
    expect(formatFileSize(1_572_864, 'en')).toBe('1.5 MB');
    expect(formatFileSize(2048, 'tr')).toBe('2,0 KB');
    expect(formatFileSize(512, 'tr')).toBe('512 B');
  });

  it('goes to the next unit instead of rounding up to 1,024 of the smaller one', () => {
    expect(formatFileSize(1_048_570, 'en')).toBe('1.0 MB');
  });

  it('follows a language change', async () => {
    await i18n.changeLanguage('tr');
    expect(formatFileSize(1_572_864)).toBe('1,5 MB');
    await i18n.changeLanguage('en');
    expect(formatFileSize(1_572_864)).toBe('1.5 MB');
  });
});

describe('formatRemaining', () => {
  const now = new Date('2026-12-09T10:00:00Z');
  const inSeconds = (seconds: number) => new Date(now.getTime() + seconds * 1000).toISOString();

  it('counts the last minute as time left, and says expired only once the moment has passed', () => {
    expect(formatRemaining(inSeconds(59), 'en', now)).toBe('<1m left');
    expect(formatRemaining(inSeconds(1), 'tr', now)).toBe("1 dk'dan az kaldı");
    expect(formatRemaining(inSeconds(0), 'en', now)).toBe('Expired');
    expect(formatRemaining(inSeconds(-30), 'tr', now)).toBe('Süresi doldu');
  });

  it('counts whole minutes, hours and days left', () => {
    expect(formatRemaining(inSeconds(60), 'en', now)).toBe('1m left');
    expect(formatRemaining(inSeconds(119), 'en', now)).toBe('1m left');
    expect(formatRemaining(inSeconds(2 * 3600), 'tr', now)).toBe('2 sa kaldı');
    expect(formatRemaining(inSeconds(3 * 86_400), 'en', now)).toBe('3d left');
  });
});
