import { screen, fireEvent } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MapSearchOverlay } from '../MapSearchOverlay';
import { PublicMapSearchOverlay } from '@/features/public-explore/PublicMapSearchOverlay';
import { LocationStep } from '@/features/share/steps/LocationStep';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';

const mockPrivate = jest.fn();
const mockPublic = jest.fn();
const mockIdle = { data: undefined, isError: false, error: null, isFetching: false, fetchStatus: 'idle' };
jest.mock('../hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    getAccuracy: () => null,
    request: async () => null,
    refresh: async () => null,
  }),
  usePlaceSearch: (...args: unknown[]) => {
    mockPrivate(...args);
    return mockIdle;
  },
  useRecentSearches: () => ({ recent: [], push: jest.fn(), remove: jest.fn() }),
}));
jest.mock('@/features/public-explore/usePublicPlaceSearch', () => ({
  usePublicPlaceSearch: (...args: unknown[]) => {
    mockPublic(...args);
    return mockIdle;
  },
}));
jest.mock('../MapSurface', () => ({ MapSurface: () => null }));

const AREA = { lat: 38.42, lng: 27.14 };

/** M-D5: every search box over a map hands on the place the map shows. */
describe('the area a place search prefers', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is the map in view on both maps', () => {
    renderWithProviders(
      <>
        <MapSearchOverlay
          radiusChip={null}
          showSearchArea={false}
          onSearchArea={jest.fn()}
          onLocate={jest.fn()}
          onPickPlace={jest.fn()}
          near={AREA}
        />
        <PublicMapSearchOverlay
          selectedDestination={null}
          onPickPlace={jest.fn()}
          onClearDestination={jest.fn()}
          onLocate={jest.fn()}
          near={AREA}
        />
      </>,
    );
    expect(mockPrivate).toHaveBeenLastCalledWith('', AREA);
    expect(mockPublic).toHaveBeenLastCalledWith('', AREA);
  });

  it('is the pin when a place is shared', () => {
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setLocation({ latitude: AREA.lat, longitude: AREA.lng });
    renderWithProviders(<LocationStep />);
    fireEvent.changeText(screen.getByLabelText('Adres'), 'Atatürk');
    expect(mockPrivate).toHaveBeenLastCalledWith('Atatürk', AREA);
  });
});
