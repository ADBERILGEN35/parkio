import { fireEvent, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPublicExplore = jest.fn(() => false);
const mockPush = jest.fn();

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'production',
    isProductionLike: true,
    apiBaseUrl: 'https://api.example.test/api/v1',
    get features() {
      return {
        smartReturn: true,
        municipalDiscovery: true,
        smartParkingAssistant: true,
        publicExplore: mockPublicExplore(),
      };
    },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

// The map screen itself is covered elsewhere; this pins only which one the route shows.
jest.mock('@/features/public-explore/PublicExploreScreen', () => ({
  PublicExploreScreen: () => {
    const { Text } = require('react-native');
    return <Text>explore-map</Text>;
  },
}));

import PublicExploreRoute from '../../../../app/(public)/explore';

describe('public Explore route (#679)', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('says Explore is unavailable, and offers sign-in, when this build does not offer it', () => {
    mockPublicExplore.mockReturnValue(false);
    renderWithProviders(<PublicExploreRoute />);

    expect(screen.getByText('Herkese açık keşif şu anda kullanılamıyor.')).toBeTruthy();
    // No map, so no anonymous request is made.
    expect(screen.queryByText('explore-map')).toBeNull();

    fireEvent.press(screen.getByText('Giriş yapın'));
    expect(mockPush).toHaveBeenCalledWith('/(auth)/login');
  });

  it('opens the Explore map when the build offers it', () => {
    mockPublicExplore.mockReturnValue(true);
    renderWithProviders(<PublicExploreRoute />);

    expect(screen.getByText('explore-map')).toBeTruthy();
    expect(screen.queryByText('Herkese açık keşif şu anda kullanılamıyor.')).toBeNull();
  });
});
