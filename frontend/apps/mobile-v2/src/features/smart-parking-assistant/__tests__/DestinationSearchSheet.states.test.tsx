import { fireEvent, screen } from '@testing-library/react-native';
import { NetworkError } from '@parkio/api-client';
import { PlaceSearchBusyError } from '@/features/places/placeSearchAnswer';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPlaceSearch = jest.fn();
let mockSavedPlaces: unknown[] = [];

jest.mock('@/features/map/hooks', () => ({
  usePlaceSearch: (...args: unknown[]) => mockPlaceSearch(...args),
}));
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  // Favourite and recent places: none.
  return {
    ...actual,
    useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
      data: queryKey.includes('saved') ? mockSavedPlaces : [],
      isError: false,
    }),
  };
});

import { DestinationSearchSheet } from '../DestinationSearchSheet';

const AREA = { lat: 38.42, lng: 27.14 };

function search(overrides: Record<string, unknown>) {
  return {
    data: undefined,
    isError: false,
    error: null,
    isFetching: false,
    refetch: jest.fn(),
    ...overrides,
  };
}

function renderSheet() {
  renderWithProviders(<DestinationSearchSheet open near={AREA} onClose={jest.fn()} onSelect={jest.fn()} />);
  fireEvent.changeText(screen.getByTestId('assistant-destination-search'), 'alsancak');
}

/** MMAP-20 (a) and E2E-M1-10: a failed place search is not "no results". */
describe('DestinationSearchSheet search states', () => {
  beforeEach(() => {
    mockPlaceSearch.mockReset();
    mockSavedPlaces = [];
  });

  // CT-4
  it('takes no more characters than the server searches for', () => {
    mockPlaceSearch.mockReturnValue(search({}));
    renderSheet();
    expect(screen.getByTestId('assistant-destination-search').props.maxLength).toBe(256);
  });

  it('lists and hands on a home without a name of its own under the word of the app', () => {
    mockPlaceSearch.mockReturnValue(search({}));
    mockSavedPlaces = [
      { id: 'h1', kind: 'HOME', label: 'Home', labelIsDefault: true, latitude: 38.42, longitude: 27.13, source: 'MAP_PIN' },
    ];
    const onSelect = jest.fn();
    renderWithProviders(<DestinationSearchSheet open near={AREA} onClose={jest.fn()} onSelect={onSelect} />);
    fireEvent.press(screen.getByLabelText(/^Ev\. /));
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ destination: { label: 'Ev' }, labelIsDefault: true });
  });

  it('says the search cannot run when the provider did not answer, and retries', () => {
    const refetch = jest.fn();
    mockPlaceSearch.mockReturnValue(
      search({ isError: true, error: new PlaceSearchBusyError(), refetch }),
    );
    renderSheet();
    expect(screen.getByText(tr['map.search.error'])).toBeTruthy();
    expect(screen.queryByText(tr['assistant.searchEmpty'])).toBeNull();
    expect(screen.queryByText('Yazımı kontrol edin.')).toBeNull();
    fireEvent.press(screen.getByTestId('assistant-destination-search-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says when only the car parks were searched, and retries', () => {
    const refetch = jest.fn();
    const shown = 'Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.';
    const data = [
      { id: 'c1', primary: 'Alsancak Katlı', secondary: 'İzmir', kind: 'CAR_PARK', lat: 38.43, lng: 27.14 },
    ];
    mockPlaceSearch.mockReturnValue(search({ data, onlyCarParks: true, refetch }));
    renderSheet();
    expect(screen.getByText(shown)).toBeOnTheScreen();
    expect(screen.getByText('Alsancak Katlı')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(refetch).toHaveBeenCalledTimes(1);

    const field = screen.getByTestId('assistant-destination-search');
    mockPlaceSearch.mockReturnValue(search({ data, onlyCarParks: true, isFetching: true }));
    fireEvent.changeText(field, 'alsanca');
    expect(screen.queryByText(shown)).toBeNull();
    // Without words the sheet lists the person's own places.
    mockPlaceSearch.mockReturnValue(search({ data, onlyCarParks: true }));
    fireEvent.changeText(field, '');
    expect(screen.queryByText(shown)).toBeNull();
  });

  it('asks for places near the map it was opened over', () => {
    mockPlaceSearch.mockReturnValue(search({ data: [] }));
    renderSheet();
    expect(mockPlaceSearch).toHaveBeenLastCalledWith('alsancak', AREA);
  });

  it.each([
    ['the server cannot be reached', { isError: true, error: new NetworkError() }],
    ['the search waits for a connection', { fetchStatus: 'paused' }],
  ])('says the device is offline when %s', (_what, state) => {
    mockPlaceSearch.mockReturnValue(search(state));
    renderSheet();
    expect(screen.getByText(tr['map.state.offline'])).toBeTruthy();
    expect(screen.queryByText(tr['assistant.searchEmpty'])).toBeNull();
  });

  it('does not say so in the moment before the request goes out', () => {
    mockPlaceSearch.mockReturnValue(search({ fetchStatus: 'idle' }));
    renderSheet();
    expect(screen.queryByText(tr['assistant.searchEmpty'])).toBeNull();
  });

  it('says nothing was found only for an answer without places', () => {
    mockPlaceSearch.mockReturnValue(search({ data: [] }));
    renderSheet();
    expect(screen.getByText(tr['assistant.searchEmpty'])).toBeTruthy();
    // DQ-9
    expect(screen.getByText('Yazımı kontrol edin.')).toBeTruthy();
    expect(screen.queryByTestId('assistant-destination-search-retry')).toBeNull();
  });

  it('lists a place the provider sent several times once (VM-N3)', () => {
    const gar = (id: string, lat: number) => ({
      id,
      primary: 'Alsancak Gar',
      secondary: 'Mimar Sinan Mahallesi, İzmir',
      displayName: 'Alsancak Gar, Mimar Sinan Mahallesi, İzmir',
      lat,
      lng: 27.1428,
    });
    mockPlaceSearch.mockReturnValue(search({ data: [gar('g1', 38.4385), gar('g2', 38.4386)] }));
    renderSheet();
    expect(screen.getAllByText('Alsancak Gar')).toHaveLength(1);
  });
});
