import { placeFullText, placeRows, placeSecondaryLine } from '../placeText';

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

/** VM-N3: the provider sent "Alsancak Gar" five times, two neighbourhoods alternating. */
describe('placeRows', () => {
  const hit = (id: string, secondary: string, lat: number, displayName = `Alsancak Gar, ${secondary}`) => ({
    id,
    primary: 'Alsancak Gar',
    secondary,
    displayName,
    lat,
    lng: 27.1428,
  });

  it('merges hits that read the same and lie together, keeping the first', () => {
    const rows = placeRows([
      hit('a', 'Mimar Sinan Mahallesi, İzmir', 38.4385),
      hit('b', 'Alsancak Mahallesi, İzmir', 38.4387),
      hit('c', 'Mimar Sinan Mahallesi, İzmir', 38.4386),
      hit('d', 'Alsancak Mahallesi, İzmir', 38.4388),
      hit('e', 'MİMAR SİNAN MAHALLESİ, İZMİR', 38.4385),
    ]);
    expect(rows.map((row) => row.place.id)).toEqual(['a', 'b']);
    expect(rows.map((row) => row.line)).toEqual([
      'Mimar Sinan Mahallesi, İzmir',
      'Alsancak Mahallesi, İzmir',
    ]);
  });

  it('keeps hits that read the same but lie apart, each with its full address', () => {
    const rows = placeRows([
      hit('a', 'İzmir', 38.4385, 'Alsancak Gar, Mimar Sinan Mahallesi, Konak, İzmir'),
      hit('b', 'İzmir', 38.4785, 'Alsancak Gar, Bostanlı Mahallesi, Karşıyaka, İzmir'),
    ]);
    expect(rows.map((row) => row.line)).toEqual([
      'Mimar Sinan Mahallesi, Konak, İzmir',
      'Bostanlı Mahallesi, Karşıyaka, İzmir',
    ]);
  });

  it('leaves a list without repeats as it is', () => {
    const rows = placeRows([hit('a', 'Konak, İzmir', 38.4385), { ...hit('b', 'Konak, İzmir', 38.4385), primary: 'Kordon' }]);
    expect(rows.map((row) => [row.place.id, row.line])).toEqual([
      ['a', 'Konak, İzmir'],
      ['b', 'Konak, İzmir'],
    ]);
  });
});
