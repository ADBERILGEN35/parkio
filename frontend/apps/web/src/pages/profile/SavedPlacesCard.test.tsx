import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { SavedPlacesCard } from './SavedPlacesCard';

// The real search panel is covered by its own tests; this one picks a fixed geocoded place.
vi.mock('@/features/smart-parking-assistant/DestinationSearchPanel', () => ({
  DestinationSearchPanel: ({
    purpose,
    onSelect,
  }: {
    purpose?: string;
    onSelect: (item: unknown) => void;
  }) => (
    <div data-testid="place-picker">
      <p>{purpose}</p>
      <button
        type="button"
        onClick={() =>
          onSelect({
            id: 'geo-1',
            source: 'GEOCODING',
            group: 'GEOCODING',
            title: 'Alsancak Gari',
            destination: {
              label: 'Alsancak Gari',
              latitude: 38.4392,
              longitude: 27.1468,
              source: 'GEOCODING',
              placeIdentity: null,
              subtitle: 'Konak, Izmir',
            },
          })
        }
      >
        pick place
      </button>
    </div>
  ),
}));

const HOME_ID = '10000000-0000-4000-8000-000000000001';
const FAVOURITE_ID = '20000000-0000-4000-8000-000000000002';
const FAVOURITE_PARKING_ID = '30000000-0000-4000-8000-000000000003';
const FACILITY_ID = '40000000-0000-4000-8000-000000000004';
const STAMP = '2026-11-30T10:00:00Z';

const PICKED_BODY = {
  label: 'Alsancak Gari',
  latitude: 38.4392,
  longitude: 27.1468,
  source: 'GEOCODING',
  placeIdentity: null,
  subtitle: 'Konak, Izmir',
};

function useSavedPlacesServer() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const record = async (request: Request) => {
    const path = new URL(request.url).pathname.replace(/^.*\/api\/v1/, '');
    const body = request.method === 'POST' || request.method === 'PUT' ? await request.json() : undefined;
    calls.push({ method: request.method, path, body });
  };
  server.use(
    http.get(`${API_BASE}/places/saved`, () =>
      HttpResponse.json({
        items: [
          {
            id: HOME_ID,
            kind: 'HOME',
            label: 'Evim',
            latitude: 38.42,
            longitude: 27.13,
            source: 'GEOCODING',
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ],
      }),
    ),
    http.put(`${API_BASE}/places/saved/work`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        id: '50000000-0000-4000-8000-000000000005',
        kind: 'WORK',
        ...PICKED_BODY,
        createdAt: STAMP,
        updatedAt: STAMP,
      });
    }),
    http.delete(`${API_BASE}/places/saved/:id`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_BASE}/places/favourites/destinations`, () =>
      HttpResponse.json({
        items: [
          {
            id: FAVOURITE_ID,
            label: 'Kordon',
            latitude: 38.43,
            longitude: 27.14,
            source: 'GEOCODING',
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ],
      }),
    ),
    http.post(`${API_BASE}/places/favourites/destinations`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        id: '60000000-0000-4000-8000-000000000006',
        ...PICKED_BODY,
        createdAt: STAMP,
        updatedAt: STAMP,
      });
    }),
    http.delete(`${API_BASE}/places/favourites/destinations/:id`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_BASE}/places/favourites/parking`, () =>
      HttpResponse.json({
        items: [
          { id: FAVOURITE_PARKING_ID, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_ID, createdAt: STAMP },
        ],
      }),
    ),
    http.delete(`${API_BASE}/places/favourites/parking/:targetId`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () =>
      HttpResponse.json(makeMunicipalFacility({ id: FACILITY_ID, displayName: 'Konak Otopark' })),
    ),
    http.get(`${API_BASE}/places/recents/destinations`, () =>
      HttpResponse.json({
        items: [1, 2].map((n) => ({
          id: `7000000${n}-0000-4000-8000-00000000000${n}`,
          label: `Recent ${n}`,
          latitude: 38.4,
          longitude: 27.1,
          source: 'GEOCODING',
          firstUsedAt: STAMP,
          lastUsedAt: STAMP,
          useCount: 1,
        })),
      }),
    ),
    http.delete(`${API_BASE}/places/recents/destinations`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_BASE}/places/recents/parking`, () =>
      HttpResponse.json({
        items: [
          {
            id: '80000000-0000-4000-8000-000000000008',
            targetKind: 'MUNICIPAL_FACILITY',
            targetId: FACILITY_ID,
            firstUsedAt: STAMP,
            lastUsedAt: STAMP,
            useCount: 1,
          },
        ],
      }),
    ),
    http.delete(`${API_BASE}/places/recents/parking`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

/** #684: the user manages home, work, favourites and recents with the existing endpoints. */
describe('SavedPlacesCard', () => {
  it('sets work from a picked place', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    fireEvent.click(await screen.findByTestId('saved-places-set-work'));
    expect(screen.getByText('Choose your work address')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

    expect(await screen.findByText('Your work address is saved.')).toBeInTheDocument();
    expect(calls).toContainEqual({ method: 'PUT', path: '/places/saved/work', body: PICKED_BODY });
    expect(screen.queryByTestId('place-picker')).not.toBeInTheDocument();
  });

  it('removes home', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    expect(await screen.findByText('Evim')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove home address' }));

    expect(await screen.findByText('Your home address is removed.')).toBeInTheDocument();
    expect(calls).toContainEqual({ method: 'DELETE', path: `/places/saved/${HOME_ID}`, body: undefined });
  });

  it('adds a favourite place and removes one', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add a favourite place' }));
    expect(screen.getByText('Choose a place to add to favourites')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));
    expect(await screen.findByText('Added to favourites.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/places/favourites/destinations',
      body: PICKED_BODY,
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Kordon from favourites' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'DELETE',
        path: `/places/favourites/destinations/${FAVOURITE_ID}`,
        body: undefined,
      }),
    );
  });

  it('removes a favourite parking facility, named from its detail', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Konak Otopark from favourites' }));
    expect(await screen.findByText('Removed from favourites.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      method: 'DELETE',
      path: `/places/favourites/parking/${FACILITY_ID}`,
      body: undefined,
    });
  });

  it('clears recent searches and recent parking', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Clear recent searches (2)' }));
    expect(await screen.findByText('Recent searches cleared.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear recent parking (1)' }));
    expect(await screen.findByText('Recent parking cleared.')).toBeInTheDocument();

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'DELETE /places/recents/destinations',
      'DELETE /places/recents/parking',
    ]);
  });
});
