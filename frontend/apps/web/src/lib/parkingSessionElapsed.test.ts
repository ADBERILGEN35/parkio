import i18n from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { elapsedMsFromStartedAt, elapsedText } from './parkingSessionElapsed';

const START = '2026-07-25T12:00:00.000Z';
const MINUTE = 60_000;
const after = (ms: number) => elapsedText(START, Date.parse(START) + ms, i18n.getFixedT(null, 'map'));

describe('parkingSessionElapsed', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('clamps negative elapsed and fails closed on invalid startedAt', () => {
    const now = Date.parse(START);
    expect(elapsedMsFromStartedAt('2026-07-25T13:00:00.000Z', now)).toBe(0);
    expect(elapsedMsFromStartedAt('not-a-date', now)).toBeNull();
    expect(elapsedText('not-a-date', now, i18n.getFixedT(null, 'map'))).toBe('under 1 min');
  });

  it.each([
    ['en', ['under 1 min', '1 min', '23 min', '1 hr', '1 hr 35 min', '49 hr 1 min']],
    ['tr', ['1 dk’dan az', '1 dk', '23 dk', '1 sa', '1 sa 35 dk', '49 sa 1 dk']],
  ])('says how long in whole minutes, in the words of the parking history: %s (LK-29)', async (language, texts) => {
    await i18n.changeLanguage(language);
    await i18n.loadNamespaces('map');
    // 23:03 as minutes and seconds read like a time of day.
    const lengths = [59_999, MINUTE, 23 * MINUTE + 3_000, 60 * MINUTE + 59_000, 95 * MINUTE, 49 * 60 * MINUTE + MINUTE];
    expect(lengths.map(after)).toEqual(texts);
  });
});
