import { placeFullText, placeSecondaryLine } from '../placeText';

describe('placeSecondaryLine', () => {
  it('leaves out a repeated name', () => {
    const place = { primary: 'Alsancak Mahallesi', secondary: 'Alsancak Mahallesi, İzmir' };
    expect(placeSecondaryLine(place)).toBe('İzmir');
    expect(placeFullText(place)).toBe('Alsancak Mahallesi, İzmir');
  });

  it('is empty when the line only repeats the name', () => {
    expect(placeSecondaryLine({ primary: 'Konak', secondary: ' konak ' })).toBe('');
    expect(placeFullText({ primary: 'Konak', secondary: 'Konak' })).toBe('Konak');
  });

  it('keeps a district line that does not repeat the name', () => {
    const place = { primary: 'Atatürk Caddesi', secondary: 'Konak, İzmir' };
    expect(placeSecondaryLine(place)).toBe('Konak, İzmir');
    expect(placeFullText(place)).toBe('Atatürk Caddesi, Konak, İzmir');
  });

  it('keeps a name that only starts like the place name', () => {
    expect(placeSecondaryLine({ primary: 'Alsancak', secondary: 'Alsancak Mahallesi, İzmir' })).toBe(
      'Alsancak Mahallesi, İzmir',
    );
  });

  it('leaves out a repeated name that itself has a comma', () => {
    const place = { primary: 'Konak, İzmir', secondary: 'Konak, İzmir, Türkiye' };
    expect(placeSecondaryLine(place)).toBe('Türkiye');
    expect(placeFullText(place)).toBe('Konak, İzmir, Türkiye');
    expect(placeSecondaryLine({ primary: 'Konak, İzmir', secondary: 'konak, izmir' })).toBe('');
  });

  it('keeps the rest of the line as the provider sent it', () => {
    expect(placeSecondaryLine({ primary: 'Kordon', secondary: 'Kordon,  Alsancak,İzmir' })).toBe('Alsancak,İzmir');
    expect(placeSecondaryLine({ primary: 'Atatürk Caddesi', secondary: 'Konak,  İzmir' })).toBe('Konak,  İzmir');
  });
});
