import { fireEvent, screen, within } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { FAVOURITE_ID, STAMP } from './savedPlacesTestDoubles';

const mockPlacesApi = {
  listSavedPlaces: jest.fn(),
  listFavouriteDestinations: jest.fn(),
  listFavouriteParking: jest.fn(),
  listRecentDestinations: jest.fn(),
  listRecentParking: jest.fn(),
};

jest.mock('@/services/api', () => ({
  // A getter: imports run before this file's consts are initialised.
  get placesApi() {
    return mockPlacesApi;
  },
  parkingApi: { getMunicipalFacility: jest.fn() },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));

jest.mock('@/features/smart-parking-assistant/DestinationSearchSheet', () => ({
  DestinationSearchSheet: () => null,
}));

import { SavedPlacesScreen } from '../SavedPlacesScreen';

const failure = () => Promise.reject(new Error('503'));

beforeEach(() => {
  jest.clearAllMocks();
  mockPlacesApi.listSavedPlaces.mockResolvedValue([]);
  mockPlacesApi.listFavouriteDestinations.mockImplementation(failure);
  mockPlacesApi.listFavouriteParking.mockImplementation(failure);
  mockPlacesApi.listRecentDestinations.mockImplementation(failure);
  mockPlacesApi.listRecentParking.mockResolvedValue([]);
});

/** MMAP-20 (c): favourites, favourite parking and recents showed nothing when their read failed. */
describe('SavedPlacesScreen when a list cannot be read', () => {
  it('says which list could not be read and reads it again on retry', async () => {
    renderWithProviders(<SavedPlacesScreen />);

    const favourites = await screen.findByTestId('saved-places-favourites-failed');
    expect(within(favourites).getByText(tr['savedPlaces.favouritesLoadFailed'])).toBeTruthy();
    expect(screen.queryByText(tr['savedPlaces.favouritesEmpty'])).toBeNull();
    const parking = await screen.findByTestId('saved-places-favourite-parking-failed');
    expect(within(parking).getByText(tr['savedPlaces.favouriteParkingLoadFailed'])).toBeTruthy();
    const recents = await screen.findByTestId('saved-places-recents-failed');
    expect(within(recents).getByText(tr['savedPlaces.recentsLoadFailed'])).toBeTruthy();

    mockPlacesApi.listFavouriteDestinations.mockResolvedValue([
      { id: FAVOURITE_ID, label: 'Kordon', latitude: 38.43, longitude: 27.14, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP },
    ]);
    fireEvent.press(within(favourites).getByText(tr['savedPlaces.retry']));
    expect(await screen.findByText('Kordon')).toBeTruthy();
    expect(mockPlacesApi.listFavouriteDestinations).toHaveBeenCalledTimes(2);

    mockPlacesApi.listFavouriteParking.mockResolvedValue([]);
    fireEvent.press(within(parking).getByText(tr['savedPlaces.retry']));
    mockPlacesApi.listRecentDestinations.mockResolvedValue([]);
    fireEvent.press(within(recents).getByText(tr['savedPlaces.retry']));
    expect(mockPlacesApi.listFavouriteParking).toHaveBeenCalledTimes(2);
    expect(mockPlacesApi.listRecentDestinations).toHaveBeenCalledTimes(2);
    // The recent parking read did not fail, so it is not asked again.
    expect(mockPlacesApi.listRecentParking).toHaveBeenCalledTimes(1);
  });
});
