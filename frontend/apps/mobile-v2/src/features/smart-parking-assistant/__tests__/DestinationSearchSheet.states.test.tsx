import { fireEvent, screen } from '@testing-library/react-native';
import { NetworkError } from '@parkio/api-client';
import { PlaceSearchBusyError } from '@/features/places/placeSearchAnswer';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPlaceSearch = jest.fn();

jest.mock('@/features/map/hooks', () => ({
  usePlaceSearch: (...args: unknown[]) => mockPlaceSearch(...args),
}));
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  // Saved, favourite and recent places: none.
  return { ...actual, useQuery: () => ({ data: [], isError: false }) };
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
  beforeEach(() => mockPlaceSearch.mockReset());

  it('says the search cannot run when the provider did not answer, and retries', () => {
    const refetch = jest.fn();
    mockPlaceSearch.mockReturnValue(
      search({ isError: true, error: new PlaceSearchBusyError(), refetch }),
    );
    renderSheet();
    expect(screen.getByText(tr['map.search.error'])).toBeTruthy();
    expect(screen.queryByText(tr['assistant.searchEmpty'])).toBeNull();
    fireEvent.press(screen.getByTestId('assistant-destination-search-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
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
