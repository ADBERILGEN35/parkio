import { fireEvent, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockRequest = jest.fn(async () => null);
const mockCanAskAgain = { current: false };

jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'denied',
    canAskAgain: mockCanAskAgain.current,
    getCanAskAgain: () => mockCanAskAgain.current,
    position: null,
    accuracy: null,
    getAccuracy: () => null,
    request: mockRequest,
    refresh: jest.fn(async () => null),
  }),
  usePlaceSearch: () => ({ data: undefined, isFetching: false }),
}));

describe('LocationStep after a permanent location denial', () => {
  beforeEach(() => {
    // React Native's Linking.openSettings is a shared jest.fn: its calls outlive a restored spy.
    jest.clearAllMocks();
    mockCanAskAgain.current = false;
    useShareDraftStore.getState().reset();
  });
  afterEach(() => jest.restoreAllMocks());

  it('opens the system settings, where the permission can still be granted', () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    renderWithProviders(<LocationStep />);
    const requestsBefore = mockRequest.mock.calls.length;
    fireEvent.press(screen.getByText('Ayarları aç'));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledTimes(requestsBefore);
  });

  it('says that it asks while the system can still show its dialog', () => {
    mockCanAskAgain.current = true;
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    renderWithProviders(<LocationStep />);
    expect(screen.queryByText('Ayarları aç')).not.toBeOnTheScreen();
    const requestsBefore = mockRequest.mock.calls.length;
    fireEvent.press(screen.getByRole('button', { name: 'Konum izni iste' }));
    expect(mockRequest).toHaveBeenCalledTimes(requestsBefore + 1);
    expect(openSettings).not.toHaveBeenCalled();
  });
});
