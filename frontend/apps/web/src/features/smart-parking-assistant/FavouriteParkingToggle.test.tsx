import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { FavouriteParkingToggle } from './FavouriteParkingToggle';

const FACILITY_ID = '40000000-0000-4000-8000-000000000004';

function useFavouriteServer(initiallyFavourited: boolean) {
  let favourited = initiallyFavourited;
  const calls: string[] = [];
  server.use(
    http.get(`${API_BASE}/places/favourites/parking/status`, ({ request }) => {
      calls.push(`GET status${new URL(request.url).search}`);
      return HttpResponse.json({ favouritedTargetIds: favourited ? [FACILITY_ID] : [] });
    }),
    http.post(`${API_BASE}/places/favourites/parking`, async ({ request }) => {
      calls.push(`POST ${JSON.stringify(await request.json())}`);
      favourited = true;
      return HttpResponse.json({
        id: '30000000-0000-4000-8000-000000000003',
        targetKind: 'MUNICIPAL_FACILITY',
        targetId: FACILITY_ID,
        createdAt: '2026-11-30T10:00:00Z',
      });
    }),
    http.delete(`${API_BASE}/places/favourites/parking/:targetId`, ({ params }) => {
      calls.push(`DELETE ${String(params.targetId)}`);
      favourited = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

/** #684: a municipal facility can be added to and removed from favourite parking. */
describe('FavouriteParkingToggle', () => {
  it('adds the facility to favourites, then removes it', async () => {
    const calls = useFavouriteServer(false);
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);

    const toggle = await screen.findByRole('button', { name: 'Add to favourites' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);

    const remove = await screen.findByRole('button', { name: 'Remove from favourites' });
    expect(remove).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(remove).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(remove);
    expect(await screen.findByRole('button', { name: 'Add to favourites' })).toBeInTheDocument();

    expect(calls).toContain(`POST {"targetKind":"MUNICIPAL_FACILITY","targetId":"${FACILITY_ID}"}`);
    expect(calls).toContain(`DELETE ${FACILITY_ID}`);
    // CON-05: the status read repeats targetIds, as Spring binds it.
    expect(calls[0]).toBe(`GET status?targetIds=${FACILITY_ID}`);
  });

  it('addresses the user as "siz" in Turkish', async () => {
    useFavouriteServer(true);
    await withLocale('tr');
    try {
      renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);
      expect(await screen.findByRole('button', { name: 'Favorilerden çıkarın' })).toBeInTheDocument();
    } finally {
      await withLocale('en');
    }
  });

  // #684 review: a retry cannot get past the limit, so the copy says what to do instead.
  it('says the favourites limit is reached', async () => {
    useFavouriteServer(false);
    server.use(
      http.post(`${API_BASE}/places/favourites/parking`, () =>
        HttpResponse.json(apiErrorBody('FAVOURITE_LIMIT_EXCEEDED', 'Favourite limit exceeded.'), { status: 409 }),
      ),
    );
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);
    const toggle = await screen.findByRole('button', { name: 'Add to favourites' });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You've reached the favourites limit. Remove one to add another.",
    );
  });

  it('refreshes the status when the favourite is already gone', async () => {
    const calls = useFavouriteServer(true);
    server.use(
      http.delete(`${API_BASE}/places/favourites/parking/:targetId`, () => {
        // Another device removed it first: the next status read no longer lists it.
        server.use(
          http.get(`${API_BASE}/places/favourites/parking/status`, () =>
            HttpResponse.json({ favouritedTargetIds: [] }),
          ),
        );
        return HttpResponse.json(apiErrorBody('FAVOURITE_PARKING_NOT_FOUND', 'Not found.'), { status: 404 });
      }),
    );
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);
    const remove = await screen.findByRole('button', { name: 'Remove from favourites' });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);

    expect(await screen.findByRole('button', { name: 'Add to favourites' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(calls).toEqual([`GET status?targetIds=${FACILITY_ID}`]);
  });

  it('renders nothing without the assistant', () => {
    const { container } = renderWithProviders(
      <FavouriteParkingToggle facilityId={FACILITY_ID} enabled={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
