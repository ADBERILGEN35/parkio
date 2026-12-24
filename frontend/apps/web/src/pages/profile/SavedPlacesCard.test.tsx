import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { meKeys } from '@/data/keys';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { FACILITY_LOOKUPS_AT_ONCE, SavedPlacesCard } from './SavedPlacesCard';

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
      <button
        type="button"
        onClick={() =>
          onSelect({
            id: 'saved:h1',
            source: 'SAVED_PLACE',
            group: 'SAVED_PLACE',
            title: 'Ev',
            labelIsDefault: true,
            destination: { label: 'Ev', latitude: 38.42, longitude: 27.13, source: 'SYSTEM' },
          })
        }
      >
        pick the home without a name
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
    http.put(`${API_BASE}/places/saved/home`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        id: HOME_ID,
        kind: 'HOME',
        ...PICKED_BODY,
        createdAt: STAMP,
        updatedAt: STAMP,
      });
    }),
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

    // Set and change wait for the saved places, so the label is the right one.
    await waitFor(() => expect(screen.getByTestId('saved-places-set-work')).toBeEnabled());
    fireEvent.click(screen.getByTestId('saved-places-set-work'));
    expect(screen.getByText('Choose your work address')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

    expect(await screen.findByText('Your work address is saved.')).toBeInTheDocument();
    expect(calls).toContainEqual({ method: 'PUT', path: '/places/saved/work', body: PICKED_BODY });
    expect(screen.queryByTestId('place-picker')).not.toBeInTheDocument();
  });

  // #684 review: "Ev ekle" is the bug in the issue's title, and user-service copies home into Smart Return.
  it('sets home from a picked place and refreshes Smart Return', async () => {
    const calls = useSavedPlacesServer();
    const { queryClient } = renderWithProviders(<SavedPlacesCard />);
    queryClient.setQueryData(meKeys.smartReturn(), { enabled: true });

    // Set and change wait for the saved places, so the label is the right one.
    await waitFor(() => expect(screen.getByTestId('saved-places-set-home')).toBeEnabled());
    fireEvent.click(screen.getByTestId('saved-places-set-home'));
    expect(screen.getByText('Choose your home address')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

    expect(await screen.findByText('Your home address is saved.')).toBeInTheDocument();
    expect(calls).toContainEqual({ method: 'PUT', path: '/places/saved/home', body: PICKED_BODY });
    expect(queryClient.getQueryState(meKeys.smartReturn())?.isInvalidated).toBe(true);
  });

  it.each(['home', 'work'])('saves a place without a name of its own as %s without one, not under the word shown for it', async (kind) => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    await waitFor(() => expect(screen.getByTestId(`saved-places-set-${kind}`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`saved-places-set-${kind}`));
    fireEvent.click(screen.getByRole('button', { name: 'pick the home without a name' }));

    await screen.findByText(`Your ${kind} address is saved.`);
    expect(calls).toEqual([
      {
        method: 'PUT',
        path: `/places/saved/${kind}`,
        body: { label: '', latitude: 38.42, longitude: 27.13, source: 'SYSTEM', placeIdentity: null, subtitle: null },
      },
    ]);
  });

  it('asks before removing home, says Smart Return turns off, and refreshes it', async () => {
    const calls = useSavedPlacesServer();
    const { queryClient } = renderWithProviders(<SavedPlacesCard smartReturnEnabled />);
    queryClient.setQueryData(meKeys.smartReturn(), { enabled: true });

    expect(await screen.findByText('Evim')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove home address' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove your home address?' });
    expect(dialog).toHaveTextContent('Removing your home address also turns Smart Return off.');
    expect(calls).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Your home address is removed.')).toBeInTheDocument();
    expect(calls).toContainEqual({ method: 'DELETE', path: `/places/saved/${HOME_ID}`, body: undefined });
    expect(queryClient.getQueryState(meKeys.smartReturn())?.isInvalidated).toBe(true);
  });

  it('keeps home when the user cancels, with focus on the safe action', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);
    const remove = await screen.findByRole('button', { name: 'Remove home address' });
    remove.focus();
    fireEvent.click(remove);
    const cancel = within(screen.getByRole('dialog', { name: 'Remove your home address?' })).getByRole('button', {
      name: 'Cancel',
    });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(remove).toHaveFocus();
    expect(calls).toEqual([]);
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

  describe('where the keyboard goes when the pressed button goes', () => {
    /** The rows are really removed, and the button is pressed as a keyboard does it. */
    function serveRows(path: string, ids: string[], row: (id: string) => object) {
      let left = ids;
      server.use(
        http.get(`${API_BASE}${path}`, () => HttpResponse.json({ items: left.map(row) })),
        http.delete(`${API_BASE}${path}/:id`, ({ params }) => {
          left = left.filter((id) => id !== params.id);
          return new HttpResponse(null, { status: 204 });
        }),
      );
      return { removeElsewhere: (id: string) => (left = left.filter((other) => other !== id)) };
    }
    const favourite = (number: string) => FAVOURITE_ID.slice(0, -1) + number;
    const place = (id: string) => ({
      id,
      label: `Place ${id.at(-1)}`,
      latitude: 38.43,
      longitude: 27.14,
      source: 'GEOCODING',
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    const press = (button: HTMLElement) => {
      button.focus();
      fireEvent.click(button);
    };
    const removeButton = (number: string) =>
      screen.findByRole('button', { name: `Remove Place ${number} from favourites` });

    it('goes to the next favourite, to the one before the last, and to "Add" when none is left', async () => {
      useSavedPlacesServer();
      serveRows('/places/favourites/destinations', ['1', '2', '3'].map(favourite), place);
      renderWithProviders(<SavedPlacesCard />);

      press(await removeButton('1'));
      await waitFor(async () => expect(await removeButton('2')).toHaveFocus());
      expect(screen.queryByText('Place 1')).not.toBeInTheDocument();
      press(await removeButton('3'));
      await waitFor(async () => expect(await removeButton('2')).toHaveFocus());
      expect(screen.queryByText('Place 3')).not.toBeInTheDocument();
      press(await removeButton('2'));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add a favourite place' })).toHaveFocus());
      expect(screen.getByText('No favourite places yet.')).toBeInTheDocument();
    });

    it('also when another device had removed the favourite before', async () => {
      useSavedPlacesServer();
      const rows = serveRows('/places/favourites/destinations', ['1', '2'].map(favourite), place);
      server.use(
        http.delete(`${API_BASE}/places/favourites/destinations/:id`, () => {
          rows.removeElsewhere(favourite('1'));
          return HttpResponse.json(apiErrorBody('FAVOURITE_DESTINATION_NOT_FOUND', 'Not found.'), { status: 404 });
        }),
      );
      renderWithProviders(<SavedPlacesCard />);

      press(await removeButton('1'));
      await waitFor(() => expect(screen.queryByText('Place 1')).not.toBeInTheDocument());
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      await waitFor(async () => expect(await removeButton('2')).toHaveFocus());
    });

    it('goes to the heading when the last favourite car park is removed', async () => {
      useSavedPlacesServer();
      serveRows('/places/favourites/parking', [FACILITY_ID], (targetId) => ({
        id: FAVOURITE_PARKING_ID,
        targetKind: 'MUNICIPAL_FACILITY',
        targetId,
        createdAt: STAMP,
      }));
      renderWithProviders(<SavedPlacesCard />);

      press(await screen.findByRole('button', { name: 'Remove Konak Otopark from favourites' }));
      const heading = screen.getByRole('heading', { name: 'Favourite parking' });
      await waitFor(() => expect(heading).toHaveFocus());
    });

    it('goes to "Set" when home is removed', async () => {
      useSavedPlacesServer();
      serveRows('/places/saved', [HOME_ID], (id) => ({ ...place(id), kind: 'HOME', label: 'Evim' }));
      renderWithProviders(<SavedPlacesCard />);

      press(await screen.findByRole('button', { name: 'Remove home address' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(screen.queryByText('Evim')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('saved-places-set-home')).toHaveFocus());
    });

    it('goes back to the button that opened the search', async () => {
      useSavedPlacesServer();
      renderWithProviders(<SavedPlacesCard />);
      const setWork = screen.getByTestId('saved-places-set-work');
      await waitFor(() => expect(setWork).toBeEnabled());

      press(setWork);
      press(screen.getByRole('button', { name: 'pick place' }));
      await waitFor(() => expect(setWork).toHaveFocus());
    });
  });

  it('asks before clearing recent destinations and recent parking', async () => {
    const calls = useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Clear recent destinations (2)' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Clear your recent destinations?' })).getByRole('button', {
        name: 'Clear',
      }),
    );
    expect(await screen.findByText('Recent destinations cleared.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear recent parking (1)' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Clear your recent parking?' })).getByRole('button', {
        name: 'Clear',
      }),
    );
    expect(await screen.findByText('Recent parking cleared.')).toBeInTheDocument();

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'DELETE /places/recents/destinations',
      'DELETE /places/recents/parking',
    ]);
  });

  // #684 review: one facility read per favourite could pass the gateway burst of 20.
  it('names favourite parking with at most four facility reads at once', async () => {
    useSavedPlacesServer();
    const ids = Array.from({ length: 10 }, (_, n) => `40000000-0000-4000-8000-00000000010${n}`);
    let inFlight = 0;
    let mostInFlight = 0;
    let reads = 0;
    server.use(
      http.get(`${API_BASE}/places/favourites/parking`, () =>
        HttpResponse.json({
          items: ids.map((targetId, n) => ({
            id: `30000000-0000-4000-8000-00000000010${n}`,
            targetKind: 'MUNICIPAL_FACILITY',
            targetId,
            createdAt: STAMP,
          })),
        }),
      ),
      http.get(`${API_BASE}/parking/facilities/:id`, async ({ params }) => {
        reads += 1;
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        const n = ids.indexOf(String(params.id));
        return HttpResponse.json(makeMunicipalFacility({ id: String(params.id), displayName: `Otopark ${n}` }));
      }),
    );
    renderWithProviders(<SavedPlacesCard />);

    expect(await screen.findByText('Otopark 9')).toBeInTheDocument();
    expect(screen.getByText('Otopark 0')).toBeInTheDocument();
    expect(reads).toBe(10);
    expect(mostInFlight).toBeLessThanOrEqual(FACILITY_LOOKUPS_AT_ONCE);
    expect(mostInFlight).toBeGreaterThan(1);
  });

  it('addresses the user as "siz" in Turkish', async () => {
    useSavedPlacesServer();
    await withLocale('tr');
    try {
      renderWithProviders(<SavedPlacesCard smartReturnEnabled />);
      expect(await screen.findByRole('button', { name: 'Son gidilenleri temizleyin (2)' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Kordon adlı yeri favorilerden kaldırın' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Ev adresini kaldırın' }));
      expect(screen.getByRole('dialog', { name: 'Ev adresiniz kaldırılsın mı?' })).toHaveTextContent(
        'Ev adresinizi kaldırırsanız Akıllı Dönüş de kapanır.',
      );
    } finally {
      await withLocale('en');
    }
  });

  it('shows its own word for a place whose label is only the default of the server', async () => {
    useSavedPlacesServer();
    const place = { latitude: 38.42, longitude: 27.13, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP };
    server.use(
      http.get(`${API_BASE}/places/saved`, () =>
        HttpResponse.json({
          items: [
            { ...place, id: HOME_ID, kind: 'HOME', label: 'Home', labelIsDefault: true },
            {
              ...place,
              id: '50000000-0000-4000-8000-000000000005',
              kind: 'WORK',
              label: 'Work',
              labelIsDefault: true,
              subtitle: 'Konak, İzmir',
            },
          ],
        }),
      ),
    );
    await withLocale('tr');
    try {
      renderWithProviders(<SavedPlacesCard />);
      expect(await screen.findByText('İş · Konak, İzmir')).toBeInTheDocument();
      // The name of the row and the name of the place.
      expect(screen.getAllByText('Ev')).toHaveLength(2);
      expect(screen.queryByText(/Home|Work/)).not.toBeInTheDocument();
    } finally {
      await withLocale('en');
    }
  });

  // #684 review: failure paths.
  it('says the favourites limit is reached instead of asking to try again', async () => {
    useSavedPlacesServer();
    server.use(
      http.post(`${API_BASE}/places/favourites/destinations`, () =>
        HttpResponse.json(apiErrorBody('FAVOURITE_LIMIT_EXCEEDED', 'Favourite limit exceeded.'), { status: 409 }),
      ),
    );
    renderWithProviders(<SavedPlacesCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a favourite place' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You've reached the favourites limit. Remove one to add another.",
    );
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('refreshes the list when a row to remove is already gone', async () => {
    useSavedPlacesServer();
    let listed = 0;
    let gone = false;
    server.use(
      http.get(`${API_BASE}/places/favourites/destinations`, () => {
        listed += 1;
        return HttpResponse.json({
          items: gone
            ? []
            : [{ id: FAVOURITE_ID, label: 'Kordon', latitude: 38.43, longitude: 27.14, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP }],
        });
      }),
      http.delete(`${API_BASE}/places/favourites/destinations/:id`, () => {
        gone = true;
        return HttpResponse.json(apiErrorBody('FAVOURITE_DESTINATION_NOT_FOUND', 'Not found.'), { status: 404 });
      }),
    );
    renderWithProviders(<SavedPlacesCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Kordon from favourites' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That was already removed; the list is refreshed.');
    await waitFor(() => expect(screen.queryByText('Kordon')).not.toBeInTheDocument());
    expect(listed).toBe(2);
  });

  it('never shows the error and the success notice together', async () => {
    useSavedPlacesServer();
    renderWithProviders(<SavedPlacesCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Konak Otopark from favourites' }));
    expect(await screen.findByText('Removed from favourites.')).toBeInTheDocument();

    server.use(
      http.delete(`${API_BASE}/places/favourites/destinations/:id`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom.'), { status: 500 }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Kordon from favourites' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't finish that. Please try again.");
    expect(screen.queryByText('Removed from favourites.')).not.toBeInTheDocument();
  });

  it('does not read "Not set yet" while saved places load or after they fail', async () => {
    useSavedPlacesServer();
    let fail = false;
    server.use(
      http.get(`${API_BASE}/places/saved`, async () => {
        if (fail) return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom.'), { status: 500 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        return HttpResponse.json({ items: [] });
      }),
    );
    const view = renderWithProviders(<SavedPlacesCard />);
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.queryByText('Not set yet')).not.toBeInTheDocument();
    expect(await screen.findAllByText('Not set yet')).toHaveLength(2);

    view.unmount();
    fail = true;
    renderWithProviders(<SavedPlacesCard />);
    expect(await screen.findAllByText("Couldn't load your saved places.")).toHaveLength(2);
    expect(screen.queryByText('Not set yet')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0);
  });
});

/** A list that fails to load must not read as "nothing saved" (the Home and Work rows already say so). */
describe('SavedPlacesCard after a failed list read', () => {
  const failed = () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom.'), { status: 500 });

  it('says the favourites could not be loaded and loads them again', async () => {
    useSavedPlacesServer();
    let fail = true;
    server.use(
      http.get(`${API_BASE}/places/favourites/destinations`, () =>
        fail
          ? failed()
          : HttpResponse.json({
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
    );
    renderWithProviders(<SavedPlacesCard />);

    expect(await screen.findByText("Couldn't load your saved places.")).toBeInTheDocument();
    expect(screen.queryByText('No favourite places yet.')).not.toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Kordon')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load your saved places.")).not.toBeInTheDocument();
  });

  it('says favourite parking could not be loaded', async () => {
    useSavedPlacesServer();
    server.use(http.get(`${API_BASE}/places/favourites/parking`, failed));
    renderWithProviders(<SavedPlacesCard />);

    expect(await screen.findByText("Couldn't load your saved places.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('prints no count of recent places that did not load, and offers to load them again', async () => {
    useSavedPlacesServer();
    server.use(http.get(`${API_BASE}/places/recents/destinations`, failed));
    renderWithProviders(<SavedPlacesCard />);

    expect(await screen.findByRole('button', { name: 'Clear recent parking (1)' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(await screen.findByText("Couldn't load your saved places.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Clear recent destinations/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
