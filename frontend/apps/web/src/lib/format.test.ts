import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { enumLabel, formatRemaining, humanizeEnum } from './format';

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
