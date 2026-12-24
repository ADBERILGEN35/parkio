import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { writeJson } from '@/services/jsonStore';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockSearch = jest.fn();

// One server answer, read whole or (as the older client method does) as its places only.
jest.mock('@/services/api', () => ({
  geocodingApi: {
    searchPlacesResponse: (...args: unknown[]) => mockSearch(...args),
    searchPlaces: async (...args: unknown[]) => (await mockSearch(...args)).results,
  },
}));

import { MapSearchOverlay } from '../MapSearchOverlay';
import { clearRecentSearches, RECENT_SEARCHES_KEY } from '../recentSearchesStorage';

const ONLY_CAR_PARKS =
  'Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.';
const carPark = {
  id: 'car-park-1',
  displayName: 'Alsancak Katlı, Konak, İzmir',
  primary: 'Alsancak Katlı',
  secondary: 'Konak, İzmir',
  kind: 'CAR_PARK',
  facilityId: 'facility-1',
  lat: 38.436,
  lng: 27.142,
};
const street = {
  id: 'place-1',
  displayName: 'Alsancak, Konak, İzmir',
  primary: 'Alsancak',
  secondary: 'Konak, İzmir',
  lat: 38.437,
  lng: 27.143,
};

function renderOverlay() {
  renderWithProviders(
    <MapSearchOverlay
      radiusChip={null}
      showSearchArea={false}
      onSearchArea={jest.fn()}
      onLocate={jest.fn()}
      onPickPlace={jest.fn()}
    />,
  );
  const input = screen.getByLabelText(tr['map.searchPlaceholder']);
  fireEvent(input, 'focus');
  fireEvent.changeText(input, 'alsancak');
}

/** E2E-M1-10: a provider that did not answer used to read "Sonuç bulunamadı" for 5 minutes. */
describe('MapSearchOverlay when the place provider does not answer', () => {
  beforeEach(() => mockSearch.mockReset());
  afterEach(() => clearRecentSearches());

  it('says the search cannot run now and asks again on retry', async () => {
    mockSearch.mockResolvedValueOnce({ results: [], degraded: true });
    renderOverlay();
    expect(await screen.findByText(tr['map.search.error'])).toBeTruthy();
    expect(screen.queryByText(tr['map.noPlaceResults'])).toBeNull();

    mockSearch.mockResolvedValueOnce({ results: [street], degraded: false });
    fireEvent.press(screen.getByText(tr['map.state.retry']));
    expect(await screen.findByText('Alsancak')).toBeTruthy();
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2));
  });

  it('says when only the car parks were searched, and asks again on retry', async () => {
    await writeJson(RECENT_SEARCHES_KEY, [{ ...street, id: 'recent-1', primary: 'Karşıyaka' }]);
    mockSearch.mockResolvedValueOnce({ results: [carPark], degraded: true });
    renderOverlay();
    expect(await screen.findByText(ONLY_CAR_PARKS)).toBeOnTheScreen();
    expect(screen.getByText('Alsancak Katlı')).toBeOnTheScreen();

    mockSearch.mockResolvedValueOnce({ results: [carPark, street], degraded: false });
    fireEvent.press(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(await screen.findByText('Alsancak')).toBeOnTheScreen();
    expect(screen.queryByText(ONLY_CAR_PARKS)).toBeNull();

    // Cleared, the box shows the places chosen before: the sentence is not about them.
    mockSearch.mockResolvedValueOnce({ results: [carPark], degraded: true });
    const input = screen.getByLabelText(tr['map.searchPlaceholder']);
    fireEvent.changeText(input, 'alsancak katlı');
    expect(await screen.findByText(ONLY_CAR_PARKS)).toBeOnTheScreen();
    fireEvent.changeText(input, '');
    expect(screen.getByText('Karşıyaka')).toBeOnTheScreen();
    expect(screen.queryByText(ONLY_CAR_PARKS)).toBeNull();
  });

  it('still says nothing was found for a real empty answer', async () => {
    mockSearch.mockResolvedValueOnce({ results: [], degraded: false });
    renderOverlay();
    expect(await screen.findByText(tr['map.noPlaceResults'])).toBeTruthy();
  });
});
