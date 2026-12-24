import { AccessibilityInfo } from 'react-native';
import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { ConflictError, NotFoundError } from '@parkio/api-client';
import { meKeys } from '@/data/keys';
import { renderWithProviders } from '@/test/renderWithProviders';
import {
  FACILITY_ID,
  FAVOURITE_ID,
  HOME_ID,
  NAMELESS_HOME_ITEM,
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

import { FACILITY_LOOKUPS_AT_ONCE, SavedPlacesScreen } from '../SavedPlacesScreen';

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
  /** Set and change wait for the saved places, so the label is the right one. */
  async function pressSet(kind: 'home' | 'work') {
    const button = await screen.findByTestId(`saved-places-set-${kind}`);
    await waitFor(() => expect(button.props.accessibilityState?.disabled).toBeFalsy());
    fireEvent.press(button);
  }

  /** ConfirmModal labels its card with the title. */
  function confirmDialog(title: string) {
    const dialog = within(screen.getByTestId('confirm-card'));
    expect(dialog.getByRole('header')).toHaveTextContent(title);
    return dialog;
  }

  it('sets work from a picked place', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    await pressSet('work');
    expect(screen.getByText('İş adresinizi seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('İş adresiniz kaydedildi.')).toBeTruthy();
    expect(mockPlacesApi.upsertWork).toHaveBeenCalledWith(PICKED_BODY);
    expect(screen.queryByTestId('place-picker')).toBeNull();
  });

  // #684 review: "Ev ekle" is the bug in the issue's title, and user-service copies home into Smart Return.
  it('sets home from a picked place and refreshes Smart Return', async () => {
    const { queryClient } = renderWithProviders(<SavedPlacesScreen />);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await pressSet('home');
    expect(screen.getByText('Ev adresinizi seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('Ev adresiniz kaydedildi.')).toBeTruthy();
    expect(mockPlacesApi.upsertHome).toHaveBeenCalledWith(PICKED_BODY);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: meKeys.smartReturn() });
  });

  it('calls a home without a name of its own by the word of the app', async () => {
    mockPlacesApi.listSavedPlaces.mockResolvedValue([
      { id: HOME_ID, kind: 'HOME', label: 'Home', labelIsDefault: true, latitude: 38.42, longitude: 27.13, source: 'GEOCODING', createdAt: STAMP, updatedAt: STAMP },
    ]);
    renderWithProviders(<SavedPlacesScreen />);
    // The title of the row and the name of the place.
    await waitFor(() => expect(screen.getAllByText('Ev')).toHaveLength(2));
    expect(screen.queryByText('Home')).toBeNull();
  });

  it.each([
    ['home', 'upsertHome'],
    ['work', 'upsertWork'],
  ] as const)('saves a place without a name of its own as %s without one', async (kind, upsert) => {
    renderWithProviders(<SavedPlacesScreen />);
    await pressSet(kind);
    fireEvent.press(screen.getByText('pick nameless home'));
    await waitFor(() =>
      expect(mockPlacesApi[upsert]).toHaveBeenCalledWith({ ...NAMELESS_HOME_ITEM.destination, label: '' }),
    );
  });

  it('asks before removing home, says Smart Return turns off, and refreshes it', async () => {
    const { queryClient } = renderWithProviders(<SavedPlacesScreen smartReturnEnabled />);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    fireEvent.press(await screen.findByLabelText('Ev adresini kaldırın'));

    const dialog = confirmDialog('Ev adresiniz kaldırılsın mı?');
    expect(dialog.getByText('Ev adresinizi kaldırırsanız Akıllı Dönüş de kapanır.')).toBeTruthy();
    expect(mockPlacesApi.deleteSavedPlace).not.toHaveBeenCalled();
    fireEvent.press(dialog.getByText('Kaldırın'));

    expect(await screen.findByText('Ev adresiniz kaldırıldı.')).toBeTruthy();
    expect(mockPlacesApi.deleteSavedPlace).toHaveBeenCalledWith(HOME_ID);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: meKeys.smartReturn() });
  });

  it('keeps home when the user cancels', async () => {
    renderWithProviders(<SavedPlacesScreen smartReturnEnabled={false} />);
    fireEvent.press(await screen.findByLabelText('Ev adresini kaldırın'));
    expect(screen.queryByText('Ev adresinizi kaldırırsanız Akıllı Dönüş de kapanır.')).toBeNull();
    fireEvent.press(confirmDialog('Ev adresiniz kaldırılsın mı?').getByText('Vazgeçin'));

    expect(screen.queryByText('Ev adresiniz kaldırılsın mı?')).not.toBeOnTheScreen();
    expect(mockPlacesApi.deleteSavedPlace).not.toHaveBeenCalled();
  });

  it('adds a favourite place and removes one', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByText('Favori yer ekleyin'));
    expect(screen.getByText('Favorilere eklenecek yeri seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));
    expect(await screen.findByText('Yer favorilere eklendi.')).toBeTruthy();
    expect(mockPlacesApi.addFavouriteDestination).toHaveBeenCalledWith(PICKED_BODY);

    fireEvent.press(await screen.findByLabelText('Kordon adlı yeri favorilerden kaldırın'));
    await waitFor(() => expect(mockPlacesApi.deleteFavouriteDestination).toHaveBeenCalledWith(FAVOURITE_ID));
  });

  it('removes a favourite parking facility, named from its detail', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Konak Otopark adlı yeri favorilerden kaldırın'));

    expect(await screen.findByText('Favorilerden kaldırıldı.')).toBeTruthy();
    expect(mockPlacesApi.removeFavouriteParking).toHaveBeenCalledWith(FACILITY_ID);
  });

  it('asks before clearing recent destinations and recent parking', async () => {
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByText('Son gidilenleri temizleyin (2)'));
    fireEvent.press(confirmDialog('Son gidilenler temizlensin mi?').getByText('Temizleyin'));
    expect(await screen.findByText('Son gidilenler temizlendi.')).toBeTruthy();

    fireEvent.press(await screen.findByText('Son park ettiğiniz yerleri temizleyin (1)'));
    fireEvent.press(confirmDialog('Son park ettiğiniz yerler temizlensin mi?').getByText('Temizleyin'));
    expect(await screen.findByText('Son park ettiğiniz yerler temizlendi.')).toBeTruthy();

    expect(mockPlacesApi.clearRecentDestinations).toHaveBeenCalledTimes(1);
    expect(mockPlacesApi.clearRecentParking).toHaveBeenCalledTimes(1);
  });

  it('says so when an action fails', async () => {
    mockPlacesApi.deleteSavedPlace.mockRejectedValue(new Error('503'));
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Ev adresini kaldırın'));
    fireEvent.press(confirmDialog('Ev adresiniz kaldırılsın mı?').getByText('Kaldırın'));
    expect(await screen.findByText('İşlem tamamlanamadı. Lütfen tekrar deneyin.')).toBeTruthy();
  });

  // #684 review: the notice sits above the list, and both platforms read it out.
  it('keeps the notice above the list and announces it', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Kordon adlı yeri favorilerden kaldırın'));

    const notice = await screen.findByTestId('saved-places-notice');
    expect(notice).toHaveTextContent('Favorilerden kaldırıldı.');
    // Android: a live region. iOS (the test platform): an announcement.
    expect(screen.getByTestId('saved-places-notice-region').props.accessibilityLiveRegion).toBe('polite');
    expect(announce).toHaveBeenCalledWith('Favorilerden kaldırıldı.');
    // Outside the scrolling list, so it stays in view.
    expect(within(screen.getByTestId('saved-places-notice-region')).getByText('Favorilerden kaldırıldı.')).toBeTruthy();
    announce.mockRestore();
  });

  it('says the favourites limit is reached instead of asking to try again', async () => {
    mockPlacesApi.addFavouriteDestination.mockRejectedValue(
      new ConflictError({ code: 'FAVOURITE_LIMIT_EXCEEDED', message: 'limit', traceId: 't1', timestamp: STAMP }),
    );
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByText('Favori yer ekleyin'));
    fireEvent.press(screen.getByText('pick place'));

    expect(
      await screen.findByText('Favori sınırına ulaştınız. Yeni bir yer eklemek için önce birini kaldırın.'),
    ).toBeTruthy();
  });

  it('refreshes the list when a row to remove is already gone', async () => {
    mockPlacesApi.deleteFavouriteDestination.mockImplementation(async () => {
      mockPlacesApi.listFavouriteDestinations.mockResolvedValue([]);
      throw new NotFoundError({
        code: 'FAVOURITE_DESTINATION_NOT_FOUND',
        message: 'gone',
        traceId: 't1',
        timestamp: STAMP,
      });
    });
    renderWithProviders(<SavedPlacesScreen />);
    fireEvent.press(await screen.findByLabelText('Kordon adlı yeri favorilerden kaldırın'));

    expect(await screen.findByText('Bu kayıt zaten kaldırılmış; liste yenilendi.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Kordon')).not.toBeOnTheScreen());
    expect(mockPlacesApi.listFavouriteDestinations).toHaveBeenCalledTimes(2);
  });

  it('does not read "Henüz ayarlanmadı" while saved places load or after they fail', async () => {
    let fail: (error: Error) => void = () => undefined;
    mockPlacesApi.listSavedPlaces.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    renderWithProviders(<SavedPlacesScreen />);
    expect(screen.getAllByText('Yükleniyor…')).toHaveLength(2);
    expect(screen.queryByText('Henüz ayarlanmadı')).toBeNull();

    fail(new Error('503'));
    expect(await screen.findAllByText('Kayıtlı yerler yüklenemedi.')).toHaveLength(2);
    expect(screen.queryByText('Henüz ayarlanmadı')).toBeNull();

    mockPlacesApi.listSavedPlaces.mockResolvedValue([]);
    fireEvent.press(screen.getAllByText('Tekrar deneyin')[0]);
    expect(await screen.findAllByText('Henüz ayarlanmadı')).toHaveLength(2);
  });

  // #684 review: one facility read per favourite could pass the gateway burst of 20.
  it('names favourite parking with at most four facility reads at once', async () => {
    const ids = Array.from({ length: 10 }, (_, n) => `40000000-0000-4000-8000-00000000010${n}`);
    mockPlacesApi.listFavouriteParking.mockResolvedValue(
      ids.map((targetId, n) => ({
        id: `30000000-0000-4000-8000-00000000010${n}`,
        targetKind: 'MUNICIPAL_FACILITY',
        targetId,
        createdAt: STAMP,
      })),
    );
    let inFlight = 0;
    let mostInFlight = 0;
    mockGetMunicipalFacility.mockImplementation(async (id: string) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { id, displayName: `Otopark ${ids.indexOf(id)}`, addressText: null };
    });
    renderWithProviders(<SavedPlacesScreen />);

    expect(await screen.findByText('Otopark 9')).toBeTruthy();
    expect(screen.getByText('Otopark 0')).toBeTruthy();
    expect(mockGetMunicipalFacility).toHaveBeenCalledTimes(10);
    expect(mostInFlight).toBeLessThanOrEqual(FACILITY_LOOKUPS_AT_ONCE);
    expect(mostInFlight).toBeGreaterThan(1);
  });
});
