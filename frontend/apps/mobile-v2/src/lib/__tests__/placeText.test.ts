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

describe('the province of a place', () => {
  it('follows the town the server names', () => {
    const place = { primary: 'Atatürk Caddesi', secondary: 'Çeşme', province: 'İzmir' };
    expect(placeSecondaryLine(place)).toBe('Çeşme, İzmir');
    expect(placeFullText(place)).toBe('Atatürk Caddesi, Çeşme, İzmir');
  });

  it('is the whole line when the server names no town', () => {
    expect(placeSecondaryLine({ primary: 'Çeşme', secondary: '', province: 'İzmir' })).toBe('İzmir');
    expect(placeSecondaryLine({ primary: 'Çeşme', secondary: 'Çeşme', province: 'İzmir' })).toBe('İzmir');
  });

  it('is not repeated when the line or the name already has it', () => {
    expect(placeSecondaryLine({ primary: 'Kordon', secondary: 'Konak, İzmir', province: 'İzmir' })).toBe('Konak, İzmir');
    expect(placeSecondaryLine({ primary: 'Kordon', secondary: 'Konak,İZMİR', province: 'İzmir' })).toBe('Konak,İZMİR');
    expect(placeSecondaryLine({ primary: 'İzmir', secondary: '', province: 'İzmir' })).toBe('');
    expect(placeSecondaryLine({ primary: 'Konak, İzmir', secondary: '', province: 'İzmir' })).toBe('');
  });

  it('is added when a street only starts with its name', () => {
    expect(placeSecondaryLine({ primary: 'İzmir Caddesi', secondary: 'Çankaya', province: 'Ankara' })).toBe(
      'Çankaya, Ankara',
    );
    expect(placeSecondaryLine({ primary: 'İzmir Caddesi', secondary: 'Çeşme', province: 'İzmir' })).toBe('Çeşme, İzmir');
  });

  it('changes nothing while the server does not send it', () => {
    for (const province of [undefined, null, '', '  ']) {
      expect(placeSecondaryLine({ primary: 'Kordon', secondary: 'Çeşme', province })).toBe('Çeşme');
    }
  });
});

/** VM-N3: the provider sent "Alsancak Gar" five times, two neighbourhoods alternating. */
describe('placeRows', () => {
  const rowsOf = <T extends Parameters<typeof placeRows>[0][number]>(places: T[]) => placeRows(places, 'Otopark');
  const hit = (id: string, secondary: string, lat: number, displayName = `Alsancak Gar, ${secondary}`) => ({
    id,
    primary: 'Alsancak Gar',
    secondary,
    displayName,
    lat,
    lng: 27.1428,
  });

  it('merges hits that read the same and lie together, keeping the first', () => {
    const rows = rowsOf([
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
    const rows = rowsOf([
      hit('a', 'İzmir', 38.4385, 'Alsancak Gar, Mimar Sinan Mahallesi, Konak, İzmir'),
      hit('b', 'İzmir', 38.4785, 'Alsancak Gar, Bostanlı Mahallesi, Karşıyaka, İzmir'),
    ]);
    expect(rows.map((row) => row.line)).toEqual([
      'Mimar Sinan Mahallesi, Konak, İzmir',
      'Bostanlı Mahallesi, Karşıyaka, İzmir',
    ]);
  });

  it('keeps the same name in two provinces as two rows with their own line', () => {
    const rows = rowsOf([
      { ...hit('a', 'Merkez', 38.4385), province: 'Manisa' },
      { ...hit('b', 'Merkez', 39.6484), province: 'Balıkesir' },
    ]);
    expect(rows.map((row) => row.line)).toEqual(['Merkez, Manisa', 'Merkez, Balıkesir']);
  });

  it('leaves a list without repeats as it is', () => {
    const rows = rowsOf([hit('a', 'Konak, İzmir', 38.4385), { ...hit('b', 'Konak, İzmir', 38.4385), primary: 'Kordon' }]);
    expect(rows.map((row) => [row.place.id, row.line])).toEqual([
      ['a', 'Konak, İzmir'],
      ['b', 'Konak, İzmir'],
    ]);
  });

  it('says of a car park that it is one, and reads any other kind as a place', () => {
    const carPark = { ...hit('a', 'İzmir', 38.4585), primary: 'Bostanlı Katlı', kind: 'CAR_PARK' };
    const places = [
      carPark,
      { ...carPark, id: 'b', secondary: '' },
      { ...hit('c', 'İzmir', 38.4385), kind: 'PIER' },
      { ...hit('d', 'Konak, İzmir', 38.4385), kind: null },
    ];
    expect(rowsOf(places).map((row) => row.line)).toEqual(['Otopark · İzmir', 'Otopark', 'İzmir', 'Konak, İzmir']);
  });

  it('keeps the mark in front of the full address of two car parks of one name', () => {
    const carPark = (id: string, lat: number, address: string) => ({
      ...hit(id, 'İstanbul', lat, address),
      primary: 'Meydan',
      kind: 'CAR_PARK',
    });
    const rows = rowsOf([
      carPark('a', 41.02, 'Meydan, Üsküdar, İstanbul'),
      carPark('b', 40.99, 'Meydan, Kadıköy, İstanbul'),
    ]);
    expect(rows.map((row) => row.line)).toEqual(['Otopark · Üsküdar, İstanbul', 'Otopark · Kadıköy, İstanbul']);
  });
});
