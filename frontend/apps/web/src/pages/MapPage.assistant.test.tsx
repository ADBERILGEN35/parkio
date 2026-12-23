import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MapPage } from '@/pages/MapPage';
// The page loads it on demand. Loaded with the tests, it is there when a test waits a second for it.
import '@/features/smart-parking-assistant/MapAssistant';

vi.mock('@/app/AppRuntimeContext', () => ({
  useParkioSdk: () => ({
    parkingApi: {
      getNearbySpots: vi.fn().mockResolvedValue([]),
      getNearbyMunicipalFacilities: vi.fn().mockResolvedValue([]),
      recommendParking: vi.fn().mockResolvedValue({
        destination: {
          label: 'Konak',
          latitude: 38.42,
          longitude: 27.13,
          source: 'GEOCODING',
        },
        generatedAt: new Date().toISOString(),
        partial: false,
        inventoryStatus: { community: 'AVAILABLE', municipal: 'AVAILABLE' },
        candidates: [],
        rankingStatus: 'APPLIED',
        rankingVersion: 'DETERMINISTIC_V1',
      }),
    },
    placesApi: {
      listSavedPlaces: vi.fn().mockResolvedValue([]),
      listFavouriteDestinations: vi.fn().mockResolvedValue([]),
      listRecentDestinations: vi.fn().mockResolvedValue([]),
      confirmRecentDestination: vi.fn().mockResolvedValue({
        id: 'r1',
        label: 'Konak',
        latitude: 38.42,
        longitude: 27.13,
        source: 'GEOCODING',
        firstUsedAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
        useCount: 1,
      }),
    },
    geocodingApi: {
      searchPlacesResponse: vi.fn().mockResolvedValue({ results: [] }),
    },
  }),
}));

vi.mock('@/auth/store', () => {
  const store = { isAuthenticated: true };
  const useAuthStore = (sel: (s: typeof store) => unknown) => sel(store);
  useAuthStore.getState = () => store;
  return {
    useAuthStore,
    useAuthStoreApi: () => ({ getState: () => store }),
  };
});

vi.mock('@/components/parking/ParkHereStartControl', () => ({
  ParkHereStartControl: () => null,
}));

vi.mock('@/components/parking/ActiveParkingSessionCard', () => ({
  ActiveParkingSessionCard: () => null,
  ActiveParkingSessionErrorCard: () => null,
}));

vi.mock('@/components/map/NearbySpotsMap', () => ({
  NearbySpotsMap: () => <div data-testid="mock-map" />,
}));

vi.mock('@/data/hooks/useMeQueries', () => ({
  useMyPreferencesQuery: () => ({ data: undefined, isPending: true }),
  useMySmartReturnQuery: () => ({ data: null, isSuccess: false }),
  useMyVehicleQuery: () => ({ data: null }),
}));

vi.mock('@/data/hooks/useParkingSessionQueries', () => ({
  useActiveParkingSessionQuery: () => ({
    data: null,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useParkingSessionLifecycleConfigQuery: () => ({ data: null }),
}));

vi.mock('@/lib/useMediaQuery', () => ({
  DESKTOP_QUERY: '(min-width: 48rem)',
  useMediaQuery: () => true,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'tr' },
  }),
}));

const shown = { search: '' };
function Address() {
  shown.search = useLocation().search;
  return null;
}

function renderMap(flag: boolean, address = '/map') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[address]} useTransitions={false}>
        <Address />
        <MapPage
          municipalDiscoveryEnabled={false}
          smartParkingAssistantEnabled={flag}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('MapPage smart parking assistant flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hides assistant entry when flag is off', () => {
    renderMap(false);
    expect(screen.queryByTestId('assistant-entry')).not.toBeInTheDocument();
  });

  it('shows assistant entry when flag is on', async () => {
    renderMap(true);
    expect(await screen.findByTestId('assistant-entry')).toBeInTheDocument();
  });

  it('opens destination search from the entry control', async () => {
    renderMap(true);
    fireEvent.click(await screen.findByTestId('assistant-entry'));
    expect(screen.getByTestId('assistant-destination-search')).toBeInTheDocument();
  });

  const WITH_DESTINATION = '/map?layers=community&destLat=38.42&destLng=27.13&destLabel=Konak&destSource=GEOCODING&candidate=c1';
  const assistantParams = () => [...new URLSearchParams(shown.search).keys()].filter((key) => /^dest|^candidate$/.test(key));

  it('restores the destination of its address and takes it out again when it is cleared', async () => {
    renderMap(true, WITH_DESTINATION);
    expect(await screen.findByTestId('assistant-recommendations-panel')).toBeInTheDocument();
    expect(assistantParams()).toEqual(expect.arrayContaining(['destLat', 'destLng', 'destLabel', 'candidate']));

    fireEvent.click(screen.getByRole('button', { name: 'assistant.clearDestination' }));

    await waitFor(() => expect(screen.queryByTestId('assistant-recommendations-panel')).not.toBeInTheDocument());
    expect(assistantParams()).toEqual([]);
  });

  it('takes an assistant address apart in a build without it, and shows nothing of it', async () => {
    renderMap(false, WITH_DESTINATION);

    await waitFor(() => expect(assistantParams()).toEqual([]));
    expect(shown.search).toContain('layers=');
    expect(screen.queryByTestId('assistant-recommendations-panel')).not.toBeInTheDocument();
  });
});
