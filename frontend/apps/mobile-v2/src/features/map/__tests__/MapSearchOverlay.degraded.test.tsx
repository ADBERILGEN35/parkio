import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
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

function renderOverlay() {
  renderWithProviders(
    <MapSearchOverlay
      radiusChip={null}
      onRadiusChipPress={jest.fn()}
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

  it('says the search cannot run now and asks again on retry', async () => {
    mockSearch.mockResolvedValueOnce({ results: [], degraded: true });
    renderOverlay();
    expect(await screen.findByText(tr['map.search.error'])).toBeTruthy();
    expect(screen.queryByText(tr['map.noPlaceResults'])).toBeNull();

    mockSearch.mockResolvedValueOnce({
      results: [
        {
          id: 'place-1',
          displayName: 'Alsancak, Konak, İzmir',
          primary: 'Alsancak',
          secondary: 'Konak, İzmir',
          lat: 38.437,
          lng: 27.143,
        },
      ],
      degraded: false,
    });
    fireEvent.press(screen.getByText(tr['map.state.retry']));
    expect(await screen.findByText('Alsancak')).toBeTruthy();
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2));
  });

  it('still says nothing was found for a real empty answer', async () => {
    mockSearch.mockResolvedValueOnce({ results: [], degraded: false });
    renderOverlay();
    expect(await screen.findByText(tr['map.noPlaceResults'])).toBeTruthy();
  });
});
