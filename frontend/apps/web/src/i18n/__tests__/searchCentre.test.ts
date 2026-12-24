import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';

/** Sentences put together from two texts: each language is checked as it is read (AY-24). */
describe('the line about the centre of a search', () => {
  it.each([
    ['currentLocation', 'mevcut konumunuzun yakını', 'mevcut konumunuzun yakınında aranıyor'],
    ['savedHome', 'kayıtlı ev alanınızın yakını', 'kayıtlı ev alanınızın yakınında aranıyor'],
    ['selectedMapPoint', 'seçilen harita noktasının yakını', 'seçilen harita noktasının yakınında aranıyor'],
    ['defaultCenter', 'İzmir şehir merkezinin yakını', 'İzmir şehir merkezinin yakınında aranıyor'],
  ])('is a sentence in Turkish for %s', async (centre, near, searching) => {
    await withLocale('tr');
    const t = i18n.getFixedT('tr', 'map');
    expect(t('near', { label: t(centre) })).toBe(near);
    expect(t('searchingNear', { label: t(centre) })).toBe(searching);
  });

  it('has the endings of Turkish in the way to Smart Return too', async () => {
    await withLocale('tr');
    const t = i18n.getFixedT('tr');
    expect(t('map:smartReturnSetup')).toMatch(/^Kayıtlı evinizin yakınında /);
    expect(t('map:preview.fitsYour')).toBe('Aracınıza uygun');
  });
});
