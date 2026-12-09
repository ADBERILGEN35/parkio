import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { DestinationSearchPanel } from './DestinationSearchPanel';

// The saved, favourite and recent places are not what this file is about.
vi.mock('@/data/hooks/useAssistantDestinationSources', () => {
  const none = { data: [], isSuccess: true };
  return { useAssistantDestinationSources: () => ({ saved: none, favourites: none, recents: none }) };
});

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
});
