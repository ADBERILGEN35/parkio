import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ConflictError, NotFoundError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';
import { FACILITY_ID, STAMP } from './savedPlacesTestDoubles';

const mockStatus = jest.fn();
const mockAdd = jest.fn();
const mockRemove = jest.fn();

jest.mock('@/services/api', () => ({
  placesApi: {
    favouriteParkingStatus: (...args: unknown[]) => mockStatus(...args),
    addFavouriteParking: (...args: unknown[]) => mockAdd(...args),
    removeFavouriteParking: (...args: unknown[]) => mockRemove(...args),
  },
}));

import { FavouriteParkingToggle } from '../FavouriteParkingToggle';

/** #684: a municipal facility can be added to and removed from favourite parking. */
function toggleEnabled() {
  const state = screen.getByTestId('favourite-parking-toggle').props.accessibilityState as {
    disabled?: boolean;
  };
  return state?.disabled === false;
}

describe('FavouriteParkingToggle', () => {
  beforeEach(() => jest.clearAllMocks());

  it('adds the facility to favourites, then removes it', async () => {
    let favourited = false;
    mockStatus.mockImplementation(async () => ({ favouritedTargetIds: favourited ? [FACILITY_ID] : [] }));
    mockAdd.mockImplementation(async () => {
      favourited = true;
      return {};
    });
    mockRemove.mockImplementation(async () => {
      favourited = false;
    });
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);

    expect(await screen.findByText('Favorilere ekleyin')).toBeTruthy();
    // Disabled until the status read answers.
    await waitFor(() => expect(toggleEnabled()).toBe(true));
    fireEvent.press(screen.getByText('Favorilere ekleyin'));
    await waitFor(() =>
      expect(mockAdd).toHaveBeenCalledWith({ targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_ID }),
    );
    expect(await screen.findByText('Favorilerden çıkarın')).toBeTruthy();
    await waitFor(() => expect(toggleEnabled()).toBe(true));
    fireEvent.press(screen.getByText('Favorilerden çıkarın'));
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith(FACILITY_ID));
    expect(await screen.findByText('Favorilere ekleyin')).toBeTruthy();
    expect(mockStatus).toHaveBeenCalledWith([FACILITY_ID], expect.anything());
  });

  // #684 review: a retry cannot get past the limit, so the copy says what to do instead.
  it('says the favourites limit is reached', async () => {
    mockStatus.mockResolvedValue({ favouritedTargetIds: [] });
    mockAdd.mockRejectedValue(
      new ConflictError({ code: 'FAVOURITE_LIMIT_EXCEEDED', message: 'limit', traceId: 't1', timestamp: STAMP }),
    );
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);
    await waitFor(() => expect(toggleEnabled()).toBe(true));
    fireEvent.press(screen.getByText('Favorilere ekleyin'));

    expect(
      await screen.findByText('Favori sınırına ulaştınız. Yeni bir yer eklemek için önce birini kaldırın.'),
    ).toBeTruthy();
  });

  it('refreshes the status when the favourite is already gone', async () => {
    mockStatus.mockResolvedValue({ favouritedTargetIds: [FACILITY_ID] });
    mockRemove.mockImplementation(async () => {
      // Another device removed it first: the next status read no longer lists it.
      mockStatus.mockResolvedValue({ favouritedTargetIds: [] });
      throw new NotFoundError({ code: 'FAVOURITE_PARKING_NOT_FOUND', message: 'gone', traceId: 't1', timestamp: STAMP });
    });
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled />);
    await waitFor(() => expect(toggleEnabled()).toBe(true));
    fireEvent.press(screen.getByText('Favorilerden çıkarın'));

    expect(await screen.findByText('Favorilere ekleyin')).toBeTruthy();
    expect(mockStatus).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Favoriler güncellenemedi. Lütfen tekrar deneyin.')).toBeNull();
  });

  it('renders nothing without the assistant', () => {
    renderWithProviders(<FavouriteParkingToggle facilityId={FACILITY_ID} enabled={false} />);
    expect(screen.queryByTestId('favourite-parking-toggle')).toBeNull();
    expect(mockStatus).not.toHaveBeenCalled();
  });
});
