import { describe, expect, it } from 'vitest';
import type { DestinationSearchItem } from '@parkio/types';
import { homeOrWorkBodyFromItem, savedPlaceBodyFromDestination } from './quick-actions';
import { createFavouriteDestinationRequestSchema } from './contracts/favourite';
import { upsertSavedPlaceRequestSchema } from './contracts/saved-place';

/** #684: a picked destination is saved as home or work, or as a favourite. */
describe('savedPlaceBodyFromDestination', () => {
  it('sends the place fields both requests accept', () => {
    const body = savedPlaceBodyFromDestination({
      label: 'Alsancak Gari',
      latitude: 38.4392,
      longitude: 27.1468,
      source: 'GEOCODING',
      placeIdentity: {
        provider: 'MAPTILER',
        providerPlaceId: 'place-1',
        canonicalKey: 'MAPTILER:place-1',
      },
      subtitle: 'Konak, Izmir',
    });
    // The requests take the provider and its place id; the canonical key stays behind.
    expect(body).toEqual({
      label: 'Alsancak Gari',
      latitude: 38.4392,
      longitude: 27.1468,
      source: 'GEOCODING',
      placeIdentity: { provider: 'MAPTILER', providerPlaceId: 'place-1' },
      subtitle: 'Konak, Izmir',
    });
    expect(upsertSavedPlaceRequestSchema.parse(body)).toEqual(body);
    expect(createFavouriteDestinationRequestSchema.parse(body)).toEqual(body);
  });

  it('sends null for a missing identity or subtitle', () => {
    const body = savedPlaceBodyFromDestination({
      label: 'Kordon',
      latitude: 38.43,
      longitude: 27.14,
      source: 'MAP_PIN',
    });
    expect(body.placeIdentity).toBeNull();
    expect(body.subtitle).toBeNull();
  });
});

describe('homeOrWorkBodyFromItem', () => {
  const item: DestinationSearchItem = {
    id: 'saved:h1',
    source: 'SAVED_PLACE',
    group: 'SAVED_PLACE',
    title: 'Ev',
    destination: { label: 'Ev', latitude: 38.42, longitude: 27.13, source: 'SYSTEM' },
  };

  it('leaves the word shown for a place without a name of its own out, and keeps a name', () => {
    const nameless = homeOrWorkBodyFromItem({ ...item, labelIsDefault: true });
    expect(nameless).toEqual({ ...savedPlaceBodyFromDestination(item.destination), label: '' });
    expect(upsertSavedPlaceRequestSchema.parse(nameless)).toEqual(nameless);

    expect(homeOrWorkBodyFromItem(item).label).toBe('Ev');
  });
});
