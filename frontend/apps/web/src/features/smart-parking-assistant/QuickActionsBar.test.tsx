import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Destination } from '@parkio/types';
import type { ReactNode } from 'react';

const mockHomeAvailability = vi.hoisted(() => ({ current: 'AVAILABLE' }));
const mockHomeLabel = vi.hoisted(() => ({ current: { label: 'Evim' } as { label: string; labelIsDefault?: boolean } }));
const mockWorkPlaces = vi.hoisted(() => ({ current: [] as object[] }));

vi.mock('@/data/hooks/useQuickActionSources', () => ({
  useQuickActionSources: () => ({
    snapshot: {
      savedPlaces: [
        {
          id: 'h1',
          kind: 'HOME',
          ...mockHomeLabel.current,
          latitude: 38.42,
          longitude: 27.13,
          source: 'SYSTEM',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        ...mockWorkPlaces.current,
      ],
      savedPlacesStatus: 'success',
      favouriteDestinations: [],
      favouriteDestinationsStatus: 'success',
      favouriteParkingCount: 0,
      favouriteParkingStatus: 'success',
      recentDestinations: [],
      recentDestinationsStatus: 'success',
      parkedCarAvailable: false,
      parkedCarStatus: 'success',
    },
    descriptors: [
      { kind: 'HOME', availability: mockHomeAvailability.current },
      { kind: 'WORK', availability: mockWorkPlaces.current.length > 0 ? 'AVAILABLE' : 'UNCONFIGURED' },
      { kind: 'FAVOURITE_DESTINATIONS', availability: 'EMPTY', count: 0 },
      { kind: 'FAVOURITE_PARKING', availability: 'EMPTY', count: 0 },
      { kind: 'RECENT_DESTINATIONS', availability: 'EMPTY', count: 0 },
    ],
    saved: { data: [] },
    favouriteDestinations: { data: [] },
    favouriteParking: { data: [] },
    recentDestinations: { data: [] },
    activeSession: { data: null },
    parkedCarAvailable: false,
  }),
}));

const mockUpsertWork = vi.hoisted(() => vi.fn());
const mockUpsertHome = vi.hoisted(() => vi.fn());

vi.mock('@/app/AppRuntimeContext', () => ({
  useParkioSdk: () => ({
    parkingApi: {},
    placesApi: { upsertWork: mockUpsertWork, upsertHome: mockUpsertHome },
  }),
}));

// #684: picking a place to save; the real panel is covered by its own tests.
vi.mock('./DestinationSearchPanel', () => ({
  DestinationSearchPanel: ({
    purpose,
    onSelect,
  }: {
    purpose?: string;
    onSelect: (item: { destination: Destination; labelIsDefault?: boolean }) => void;
  }) => (
    <div data-testid="save-place-picker">
      <p>{purpose}</p>
      <button
        type="button"
        onClick={() =>
          onSelect({
            destination: {
              label: 'Ofis',
              latitude: 38.44,
              longitude: 27.15,
              source: 'GEOCODING',
              placeIdentity: null,
              subtitle: null,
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

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import { QuickActionsBar } from './QuickActionsBar';

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('QuickActionsBar', () => {
  it('renders nothing when assistant disabled', () => {
    const { container } = wrap(
      <QuickActionsBar
        enabled={false}
        authenticated
        onSelectDestination={vi.fn()}
        onParkedCar={vi.fn()}
        onSelectFavouriteParking={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('selects HOME through selectAssistantDestination path', () => {
    const onSelectDestination = vi.fn();
    wrap(
      <QuickActionsBar
        enabled
        authenticated
        onSelectDestination={onSelectDestination}
        onParkedCar={vi.fn()}
        onSelectFavouriteParking={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('qa-home'));
    expect(onSelectDestination).toHaveBeenCalledTimes(1);
    const [dest, origin] = onSelectDestination.mock.calls[0] as [Destination, string];
    expect(dest.label).toBe('Evim');
    expect(origin).toBe('HOME_QUICK_ACTION');
  });

  it('names a home and a work place without a label of their own in the words of the page', () => {
    mockHomeLabel.current = { label: 'Home', labelIsDefault: true };
    mockWorkPlaces.current = [
      { id: 'w1', kind: 'WORK', label: 'Work', labelIsDefault: true, latitude: 38.45, longitude: 27.15, source: 'SYSTEM' },
    ];
    try {
      const onSelectDestination = vi.fn();
      wrap(
        <QuickActionsBar
          enabled
          authenticated
          onSelectDestination={onSelectDestination}
          onParkedCar={vi.fn()}
          onSelectFavouriteParking={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('qa-home'));
      fireEvent.click(screen.getByTestId('qa-work'));
      expect(onSelectDestination.mock.calls.map(([destination]) => (destination as Destination).label)).toEqual([
        'assistant.quickActions.home',
        'assistant.quickActions.work',
      ]);
    } finally {
      mockHomeLabel.current = { label: 'Evim' };
      mockWorkPlaces.current = [];
    }
  });

  // #684: "İş ekle" used to open a plain search and save nothing.
  it('picks a place for unconfigured WORK and saves it as work', async () => {
    mockUpsertWork.mockResolvedValue({ id: 'w1', kind: 'WORK', label: 'Ofis' });
    const onSelectDestination = vi.fn();
    wrap(
      <QuickActionsBar
        enabled
        authenticated
        onSelectDestination={onSelectDestination}
        onParkedCar={vi.fn()}
        onSelectFavouriteParking={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('qa-work'));
    expect(screen.getByText('assistant.quickActions.pickWork')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

    await waitFor(() =>
      expect(mockUpsertWork).toHaveBeenCalledWith({
        label: 'Ofis',
        latitude: 38.44,
        longitude: 27.15,
        source: 'GEOCODING',
        placeIdentity: null,
        subtitle: null,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('assistant.quickActions.workSaved');
    expect(screen.queryByTestId('save-place-picker')).not.toBeInTheDocument();
    // Saving is not choosing a destination.
    expect(onSelectDestination).not.toHaveBeenCalled();
  });

  it('saves a home without a name of its own as work without one', async () => {
    mockUpsertWork.mockClear();
    mockUpsertWork.mockResolvedValue({ id: 'w1', kind: 'WORK', label: 'Work', labelIsDefault: true });
    wrap(
      <QuickActionsBar
        enabled
        authenticated
        onSelectDestination={vi.fn()}
        onParkedCar={vi.fn()}
        onSelectFavouriteParking={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('qa-work'));
    fireEvent.click(screen.getByRole('button', { name: 'pick the home without a name' }));

    await waitFor(() =>
      expect(mockUpsertWork).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ label: '', latitude: 38.42 })),
    );
  });

  // #684 review: "Ev ekle" is the bug in the issue's title.
  it('picks a place for unconfigured HOME and saves it as home', async () => {
    mockHomeAvailability.current = 'UNCONFIGURED';
    mockUpsertHome.mockResolvedValue({ id: 'h2', kind: 'HOME', label: 'Ofis' });
    const onSelectDestination = vi.fn();
    try {
      wrap(
        <QuickActionsBar
          enabled
          authenticated
          onSelectDestination={onSelectDestination}
          onParkedCar={vi.fn()}
          onSelectFavouriteParking={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('qa-home'));
      expect(screen.getByText('assistant.quickActions.pickHome')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'pick place' }));

      await waitFor(() =>
        expect(mockUpsertHome).toHaveBeenCalledWith({
          label: 'Ofis',
          latitude: 38.44,
          longitude: 27.15,
          source: 'GEOCODING',
          placeIdentity: null,
          subtitle: null,
        }),
      );
      expect(await screen.findByRole('status')).toHaveTextContent('assistant.quickActions.homeSaved');
      expect(onSelectDestination).not.toHaveBeenCalled();
    } finally {
      mockHomeAvailability.current = 'AVAILABLE';
    }
  });
});
