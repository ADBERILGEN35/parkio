import type { GeocodeResult } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { PlaceSearch } from './PlaceSearch';

const BUSY = 'Search is busy right now. Try again in a moment.';

function place(id: string, primary: string): GeocodeResult {
  return { id, primary, secondary: 'İzmir', displayName: `${primary}, İzmir`, lat: 38.42, lng: 27.14 };
}

const konakMatches = [place('1', 'Konak'), place('2', 'Konak Mahallesi')];

/** Serves each answer in turn, then repeats the last one, and counts the requests. */
function serveSearch(...answers: object[]) {
  const calls = { count: 0 };
  server.use(
    http.get(`${API_BASE}/geocoding/search`, () => {
      const answer = answers[Math.min(calls.count, answers.length - 1)];
      calls.count += 1;
      return HttpResponse.json(answer);
    }),
  );
  return calls;
}

async function typeKonak() {
  const input = screen.getByLabelText('Search location');
  await userEvent.setup().type(input, 'Konak');
  return input;
}

describe('PlaceSearch', () => {
  it('keeps several matches listed, without asking again, when the search button is pressed', async () => {
    const calls = serveSearch({ results: konakMatches });
    const onSelect = vi.fn();
    renderWithProviders(<PlaceSearch onSelect={onSelect} />);
    const input = await typeKonak();
    await screen.findByRole('option', { name: /Konak Mahallesi/ });

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    // Longer than the delay after which a blurred field closes its list.
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(input).toHaveFocus();
    expect(calls.count).toBe(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('maxlength', '256');
  });

  it('asks again on submit once the area to prefer has changed', async () => {
    const calls = serveSearch({ results: konakMatches });
    function Page() {
      const [near, setNear] = useState({ lat: 38.4, lng: 27.1 });
      return (
        <>
          <PlaceSearch onSelect={() => undefined} near={near} />
          <button type="button" onClick={() => setNear({ lat: 39.9, lng: 32.9 })}>
            Move
          </button>
        </>
      );
    }
    renderWithProviders(<Page />);
    await typeKonak();
    await screen.findByRole('option', { name: /Konak Mahallesi/ });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Move' }));
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => expect(calls.count).toBe(2));
  });

  it('says that nothing was found after the search button is pressed', async () => {
    serveSearch({ results: [] });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();
    await screen.findByText('No places found');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(screen.getByText('No places found')).toBeInTheDocument();
  });

  it('shows that the search failed when the search button is pressed while it is failing', async () => {
    server.use(http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({}, { status: 500 })));
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();
    await screen.findByText('Could not load suggestions');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(screen.getByText('Could not load suggestions')).toBeInTheDocument();
  });

  it('says the search is busy, not that nothing was found, and asks once more by itself', async () => {
    const calls = serveSearch({ results: [], degraded: true }, { results: konakMatches });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();

    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(screen.queryByText('No places found')).not.toBeInTheDocument();
    expect(
      await screen.findByRole('option', { name: /Konak Mahallesi/ }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(calls.count).toBe(2);
  });

  it('keeps saying the search is busy when the second answer is degraded too', async () => {
    const calls = serveSearch({ results: [], degraded: true });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();

    await waitFor(() => expect(calls.count).toBe(2), { timeout: 4000 });
    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(screen.queryByText('No places found')).not.toBeInTheDocument();
  });

  describe('pressed before the suggestions arrive', () => {
    /** Types and presses the button at once, while the typed lookup is still on its way. */
    async function typeAndSearchAtOnce(onSelect: (result: GeocodeResult) => void) {
      server.use(
        http.get(`${API_BASE}/geocoding/search`, async () => {
          await delay(200);
          return HttpResponse.json({ results: konakMatches });
        }),
      );
      renderWithProviders(<PlaceSearch onSelect={onSelect} />);
      const user = userEvent.setup();
      const input = screen.getByLabelText('Search location');
      await user.type(input, 'Konak');
      await user.click(screen.getByRole('button', { name: 'Search' }));
      return { user, input };
    }

    it('lists the matches, which a mouse can choose', async () => {
      const onSelect = vi.fn();
      const { user, input } = await typeAndSearchAtOnce(onSelect);

      const option = await screen.findByRole('option', { name: /Konak Mahallesi/ });
      await user.click(within(option).getByText('Konak Mahallesi'));

      expect(onSelect).toHaveBeenCalledWith(konakMatches[1]);
      expect(input).toHaveValue('Konak Mahallesi');
    });

    it('lists the matches, which the keyboard can choose', async () => {
      const onSelect = vi.fn();
      const { user, input } = await typeAndSearchAtOnce(onSelect);
      await screen.findByRole('option', { name: /Konak Mahallesi/ });

      expect(input).toHaveFocus();
      await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');

      expect(onSelect).toHaveBeenCalledWith(konakMatches[1]);
    });
  });
});
