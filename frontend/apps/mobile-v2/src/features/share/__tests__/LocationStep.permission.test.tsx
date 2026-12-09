import { fireEvent, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockRequest = jest.fn(async () => null);

jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'denied',
    canAskAgain: false,
    getCanAskAgain: () => false,
    position: null,
    accuracy: null,
    request: mockRequest,
    refresh: jest.fn(async () => null),
  }),
  usePlaceSearch: () => ({ data: undefined, isFetching: false }),
}));

describe('LocationStep after a permanent location denial', () => {
  beforeEach(() => useShareDraftStore.getState().reset());

  it('opens the system settings, where the permission can still be granted', () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    renderWithProviders(<LocationStep />);
    const requestsBefore = mockRequest.mock.calls.length;
    fireEvent.press(screen.getByText('Ayarları aç'));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledTimes(requestsBefore);
  });
});
