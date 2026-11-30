import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import {
  FACILITY_ID,
  FAVOURITE_ID,
  HOME_ID,
  PICKED_DESTINATION,
  STAMP,
} from './savedPlacesTestDoubles';

const mockPlacesApi = {
  listSavedPlaces: jest.fn(),
  listFavouriteDestinations: jest.fn(),
  listFavouriteParking: jest.fn(),
  listRecentDestinations: jest.fn(),
  listRecentParking: jest.fn(),
  upsertHome: jest.fn(),
  upsertWork: jest.fn(),
  deleteSavedPlace: jest.fn(),
  addFavouriteDestination: jest.fn(),
  deleteFavouriteDestination: jest.fn(),
  removeFavouriteParking: jest.fn(),
  clearRecentDestinations: jest.fn(),
  clearRecentParking: jest.fn(),
};
const mockGetMunicipalFacility = jest.fn();

jest.mock('@/services/api', () => ({
  // A getter: imports run before this file's consts are initialised.
  get placesApi() {
    return mockPlacesApi;
  },
  parkingApi: { getMunicipalFacility: (...args: unknown[]) => mockGetMunicipalFacility(...args) },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));

jest.mock('@/features/smart-parking-assistant/DestinationSearchSheet', () => ({
  DestinationSearchSheet: (props: never) => {
    const { PickerSheetDouble } = require('./savedPlacesTestDoubles');
    return <PickerSheetDouble {...(props as object)} />;
  },
}));

import { SavedPlacesScreen } from '../SavedPlacesScreen';

beforeEach(() => {
  jest.clearAllMocks();
  mockPlacesApi.listSavedPlaces.mockResolvedValue([
    { id: HOME_ID, kind: 'HOME', label: 'Evim', latitude: 38.42, longitude: 27.13, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP },
  ]);
  mockPlacesApi.listFavouriteDestinations.mockResolvedValue([
    { id: FAVOURITE_ID, label: 'Kordon', latitude: 38.43, longitude: 27.14, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP },
  ]);
  mockPlacesApi.listFavouriteParking.mockResolvedValue([
    { id: '30000000-0000-4000-8000-000000000003', targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_ID, createdAt: STAMP },
  ]);
  mockPlacesApi.listRecentDestinations.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
  mockPlacesApi.listRecentParking.mockResolvedValue([{ id: 'p1' }]);
  mockGetMunicipalFacility.mockResolvedValue({ id: FACILITY_ID, displayName: 'Konak Otopark', addressText: 'Konak' });
  for (const name of [
    'upsertHome',
    'upsertWork',
    'deleteSavedPlace',
    'addFavouriteDestination',
    'deleteFavouriteDestination',
    'removeFavouriteParking',
    'clearRecentDestinations',
    'clearRecentParking',
  ] as const) {
    mockPlacesApi[name].mockResolvedValue(undefined);
  }
});

const PICKED_BODY = { ...PICKED_DESTINATION };

/** #684: the user manages home, work, favourites and recents with the existing endpoints. */
describe('SavedPlacesScreen', () => {
  it('sets work from a picked place', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByTestId('saved-places-set-work'));
    expect(screen.getByText('İş adresinizi seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('İş adresiniz kaydedildi.')).toBeTruthy();
    expect(mockPlacesApi.upsertWork).toHaveBeenCalledWith(PICKED_BODY);
    expect(screen.queryByTestId('place-picker')).toBeNull();
  });

  it('removes home', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Ev adresini kaldırın'));

    expect(await screen.findByText('Ev adresiniz kaldırıldı.')).toBeTruthy();
    expect(mockPlacesApi.deleteSavedPlace).toHaveBeenCalledWith(HOME_ID);
  });

  it('adds a favourite place and removes one', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByText('Favori yer ekleyin'));
    expect(screen.getByText('Favorilere eklenecek yeri seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));
    expect(await screen.findByText('Yer favorilere eklendi.')).toBeTruthy();
    expect(mockPlacesApi.addFavouriteDestination).toHaveBeenCalledWith(PICKED_BODY);

    fireEvent.press(await screen.findByLabelText('Kordon favorilerden kaldırın'));
    await waitFor(() => expect(mockPlacesApi.deleteFavouriteDestination).toHaveBeenCalledWith(FAVOURITE_ID));
  });

  it('removes a favourite parking facility, named from its detail', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Konak Otopark favorilerden kaldırın'));

    expect(await screen.findByText('Favorilerden kaldırıldı.')).toBeTruthy();
    expect(mockPlacesApi.removeFavouriteParking).toHaveBeenCalledWith(FACILITY_ID);
  });

  it('clears recent searches and recent parking', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByText('Son aranan yerleri temizleyin (2)'));
    expect(await screen.findByText('Son aranan yerler temizlendi.')).toBeTruthy();
    fireEvent.press(await screen.findByText('Son park ettiğiniz yerleri temizleyin (1)'));
    expect(await screen.findByText('Son park ettiğiniz yerler temizlendi.')).toBeTruthy();

    expect(mockPlacesApi.clearRecentDestinations).toHaveBeenCalledTimes(1);
    expect(mockPlacesApi.clearRecentParking).toHaveBeenCalledTimes(1);
  });

  it('says so when an action fails', async () => {
    mockPlacesApi.deleteSavedPlace.mockRejectedValue(new Error('503'));
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Ev adresini kaldırın'));
    expect(await screen.findByText('İşlem tamamlanamadı. Lütfen tekrar deneyin.')).toBeTruthy();
  });
});
