import type { GeocodeResult } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import { placeAreaLabel, rankPlaceSuggestions } from './placeSuggestions';

/** The visible map over Konak, İzmir (the default map centre). */
const IZMIR = { lat: 38.4237, lng: 27.1428 };

describe('placeAreaLabel', () => {
  const konak = (secondary: string, province?: string | null) => place({ id: 'k', secondary, province });

  it('adds the province to a town that does not name it', () => {
    expect(placeAreaLabel(konak('Derik', 'Mardin'))).toBe('Derik, Mardin');
    expect(placeAreaLabel(konak('Konak', 'İzmir'))).toBe('Konak, İzmir');
  });

  it('does not say the province twice, whatever its case', () => {
    expect(placeAreaLabel(konak('Konak, İzmir', 'İzmir'))).toBe('Konak, İzmir');
    expect(placeAreaLabel(konak('KONAK, IĞDIR', 'Iğdır'))).toBe('KONAK, IĞDIR');
    expect(placeAreaLabel(konak('izmir', 'İzmir'))).toBe('izmir');
  });

  it('reads an answer without a province as before', () => {
    expect(placeAreaLabel(konak('Derik'))).toBe('Derik');
    expect(placeAreaLabel(konak('Derik', null))).toBe('Derik');
    expect(placeAreaLabel(konak('Derik', ' '))).toBe('Derik');
    // Without a town the full address is shown, which names the province itself.
    expect(placeAreaLabel(konak('', 'İzmir'))).toBe('Konak, İzmir, Türkiye');
  });
});

function place(overrides: Partial<GeocodeResult> & Pick<GeocodeResult, 'id'>): GeocodeResult {
  return {
    displayName: 'Konak, İzmir, Türkiye',
    primary: 'Konak',
    secondary: 'İzmir',
    lat: 38.4189,
    lng: 27.1287,
    ...overrides,
  };
}

const konakSivas = place({ id: 'sivas', secondary: 'Yıldızeli, Sivas', lat: 39.86, lng: 36.6 });
const konakIzmir = place({ id: 'izmir' });
const konakUsak = place({ id: 'usak', secondary: 'Banaz, Uşak', lat: 38.74, lng: 29.75 });
const konakPierWay = place({
  id: 'way-1',
  primary: 'Konak Pier',
  secondary: 'Konak, İzmir',
  lat: 38.4196,
  lng: 27.1276,
});
const konakPierNode = place({
  id: 'node-2',
  primary: 'Konak pier ',
  secondary: 'Konak,  İzmir',
  lat: 38.4201,
  lng: 27.1283,
});

describe('rankPlaceSuggestions (#811)', () => {
  it('drops a suggestion that repeats the name and area of one close by', () => {
    // The provider returns one place twice, e.g. as an OSM way and an OSM node.
    expect(rankPlaceSuggestions([konakPierWay, konakPierNode], null, 5)).toEqual([konakPierWay]);
  });

  it('folds Turkish capitals when it compares names', () => {
    const upper = place({ id: 'upper', primary: 'İNCİRALTI', secondary: 'Balçova, İzmir' });
    const lower = place({ id: 'lower', primary: 'inciraltı', secondary: 'balçova, izmir' });
    expect(rankPlaceSuggestions([upper, lower], null, 5)).toEqual([upper]);
  });

  it('keeps places with the same name that are far apart', () => {
    const streetIzmir = place({ id: 'a', primary: 'Atatürk Caddesi', secondary: 'İzmir' });
    const streetIzmirNorth = place({
      id: 'b',
      primary: 'Atatürk Caddesi',
      secondary: 'İzmir',
      lat: 38.62,
      lng: 27.07,
    });
    expect(rankPlaceSuggestions([streetIzmir, streetIzmirNorth], null, 5)).toEqual([
      streetIzmir,
      streetIzmirNorth,
    ]);
  });

  it('drops a repeated provider id', () => {
    expect(rankPlaceSuggestions([konakIzmir, { ...konakIzmir }], null, 5)).toEqual([konakIzmir]);
  });

  it('lists places near the visible map first and keeps the provider order within each group', () => {
    expect(
      rankPlaceSuggestions([konakSivas, konakUsak, konakIzmir, konakPierWay], IZMIR, 5),
    ).toEqual([konakIzmir, konakPierWay, konakSivas, konakUsak]);
  });

  it('keeps the provider order when there is no visible map', () => {
    expect(rankPlaceSuggestions([konakSivas, konakIzmir], null, 5)).toEqual([konakSivas, konakIzmir]);
    expect(rankPlaceSuggestions([konakSivas, konakIzmir], undefined, 5)).toEqual([
      konakSivas,
      konakIzmir,
    ]);
  });

  it('ignores a visible-map point that is not a coordinate', () => {
    expect(
      rankPlaceSuggestions([konakSivas, konakIzmir], { lat: Number.NaN, lng: 27.14 }, 5),
    ).toEqual([konakSivas, konakIzmir]);
  });

  it('returns at most the given number of suggestions, after ranking and dropping repeats', () => {
    const far = Array.from({ length: 6 }, (_, index) =>
      place({ id: `far-${index}`, secondary: `Town ${index}`, lat: 40 + index, lng: 33 }),
    );
    expect(
      rankPlaceSuggestions([...far, konakPierWay, konakPierNode, konakIzmir], IZMIR, 5).map(
        (result) => result.id,
      ),
    ).toEqual(['way-1', 'izmir', 'far-0', 'far-1', 'far-2']);
  });
});
