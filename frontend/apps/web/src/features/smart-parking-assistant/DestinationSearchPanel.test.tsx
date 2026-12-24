import type { SavedPlace } from '@parkio/types';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { DestinationSearchPanel } from './DestinationSearchPanel';

const saved = vi.hoisted(() => ({ places: [] as unknown[] }));
vi.mock('@/data/hooks/useAssistantDestinationSources', () => {
  const none = { data: [], isSuccess: true };
  return {
    useAssistantDestinationSources: () => ({
      saved: { data: saved.places, isSuccess: true },
      favourites: none,
      recents: none,
    }),
  };
});

const home = {
  id: 'h1',
  kind: 'HOME',
  label: 'Evim',
  latitude: 38.42,
  longitude: 27.13,
  source: 'SYSTEM',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
} as unknown as SavedPlace;

describe('DestinationSearchPanel', () => {
  it('says the search is busy, not that it is unavailable, while the lookup is asked again', async () => {
    server.use(
      http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({ results: [], degraded: true })),
    );
    renderWithProviders(
      <DestinationSearchPanel open onClose={() => undefined} onSelect={() => undefined} />,
    );

    await userEvent.setup().type(screen.getByRole('combobox'), 'Konak');

    expect(await screen.findByText('Search is busy right now. Try again in a moment.')).toBeInTheDocument();
    expect(screen.queryByText(/Address search is unavailable/)).not.toBeInTheDocument();
  });

  it('says that only car parks were searched, beside the ones that matched', async () => {
    const found = {
      id: 'car-park:1',
      kind: 'CAR_PARK',
      facilityId: '5b0c2f0e-0000-4000-8000-000000000001',
      displayName: 'Konak Otoparkı, İzmir',
      primary: 'Konak Otoparkı',
      secondary: 'Konak, İzmir',
      lat: 38.42,
      lng: 27.13,
    };
    server.use(
      http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({ results: [found], degraded: true })),
    );
    renderWithProviders(<DestinationSearchPanel open onClose={() => undefined} onSelect={() => undefined} />);

    await userEvent.setup().type(screen.getByRole('combobox'), 'Konak');

    expect(await screen.findByRole('option', { name: /Konak Otoparkı/ })).toBeInTheDocument();
    expect(
      screen.getByText("Address search isn't responding right now. Only known car parks are shown."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Address search is unavailable/)).not.toBeInTheDocument();
  });

  it('offers a home without a label of its own in the language of the page', async () => {
    saved.places = [{ ...home, label: 'Home', labelIsDefault: true }];
    await withLocale('tr');
    try {
      const onSelect = vi.fn();
      renderWithProviders(<DestinationSearchPanel open onClose={() => undefined} onSelect={onSelect} />);
      const option = await screen.findByRole('option');
      expect(option).toHaveTextContent('Ev');
      expect(option).not.toHaveTextContent('Home');
      await userEvent.setup().click(option);
      expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ title: 'Ev', destination: { label: 'Ev' } });
    } finally {
      saved.places = [];
      await withLocale('en');
    }
  });

  describe('as a combobox', () => {
    afterEach(() => {
      saved.places = [];
    });

    it('is collapsed, without a list, while there is nothing to choose', async () => {
      const { container } = renderWithProviders(
        <DestinationSearchPanel open onClose={() => undefined} onSelect={() => undefined} />,
      );
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('No results found.');
      expect((await axe(container)).violations).toEqual([]);
    });

    it('lists options in named groups, and nothing else, once there are some', async () => {
      saved.places = [home];
      server.use(
        http.get(`${API_BASE}/geocoding/search`, () =>
          HttpResponse.json({
            results: [
              {
                id: 'g1',
                displayName: 'Ev Sokak, Derik, Mardin',
                primary: 'Ev Sokak',
                secondary: 'Derik',
                province: 'Mardin',
                lat: 37.36,
                lng: 40.26,
              },
            ],
          }),
        ),
      );
      const { container } = renderWithProviders(
        <DestinationSearchPanel open onClose={() => undefined} onSelect={() => undefined} />,
      );
      await userEvent.setup().type(screen.getByRole('combobox'), 'Evi');

      const list = await screen.findByRole('listbox');
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-controls', list.id);
      const found = await within(list).findByRole('group', { name: 'Search results' });
      expect(within(list).getByRole('group', { name: 'Saved places' })).toHaveTextContent('Evim');
      // The province tells two places of one name apart.
      expect(within(found).getByRole('option')).toHaveTextContent('Derik, Mardin');
      expect(within(list).queryByRole('heading')).not.toBeInTheDocument();
      expect(within(list).queryByRole('status')).not.toBeInTheDocument();
      expect((await axe(container)).violations).toEqual([]);
    });
  });
});
