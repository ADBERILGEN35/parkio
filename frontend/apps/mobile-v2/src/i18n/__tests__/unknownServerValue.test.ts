import { translatorFor } from '../translate';
import type { TranslationKey } from '../translations';

/**
 * An installed app meets values the server learned after it was built: a status, a reason, a type.
 * `t(`status.${value}`)` then has no text, and the key itself was shown ("status.PAUSED").
 */
describe('a value this build has no text for', () => {
  const turkish = translatorFor('tr');
  const english = translatorFor('en');
  const shown = (key: string) => [turkish(key as TranslationKey), english(key as TranslationKey)];

  it.each([
    ['status.ADDED_LATER', 'Durumu bilinmiyor', 'Status unknown'],
    ['vehicle.ADDED_LATER', 'Başka araç türü', 'Other vehicle type'],
    ['context.ADDED_LATER', 'Bilinmiyor', 'Unknown'],
    ['legal.ADDED_LATER', 'Yasal durumu bilinmiyor', 'Legal status unknown'],
    ['report.ADDED_LATER', 'Başka bir neden', 'Another reason'],
    ['reports.target.ADDED_LATER', 'Başka bir içerik', 'Other content'],
    ['reports.appeal.ADDED_LATER', 'İtiraz edildi', 'Appealed'],
    ['impact.source.ADDED_LATER', 'Puan hareketi', 'Points update'],
    ['map.municipal.access.ADDED_LATER', 'Erişim bilinmiyor', 'Access unknown'],
    // Staff pages: a group without a word of its own.
    ['mod.severity.ADDED_LATER', 'Bilinmiyor', 'Unknown'],
    ['mod.filter.ADDED_LATER', 'Bilinmiyor', 'Unknown'],
    ['mod.outcome.ADDED_LATER', 'Bilinmiyor', 'Unknown'],
  ])('says %s in words', (key, tr, en) => {
    expect(shown(key)).toEqual([tr, en]);
  });

  it('keeps every text it has', () => {
    expect(shown('status.ACTIVE')).toEqual(['Aktif', 'Active']);
  });
});
