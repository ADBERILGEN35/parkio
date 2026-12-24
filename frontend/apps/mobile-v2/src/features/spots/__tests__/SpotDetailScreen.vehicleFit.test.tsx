import { screen } from '@testing-library/react-native';
import type { Spot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { parkingApi } from '@/services/api';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'spot-sizes' }),
}));

jest.mock('@/services/api', () => ({
  parkingApi: {
    getMySpots: jest.fn(),
    getSpot: jest.fn(),
  },
}));

jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;

function activeSpot(suitableVehicleTypes: Spot['suitableVehicleTypes']): Spot {
  return {
    id: 'spot-sizes',
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Kıbrıs Şehitleri yan sokağı, Alsancak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes,
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    ownerUserId: 'owner-1',
    confidenceScore: 10,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

/**
 * #811: cards and the map sheet show two sizes and "+N", but the detail screen is where a driver
 * checks the fit, so it names every size: a van driver must see "Panelvan" on a spot that lists it.
 */
describe('spot details: every listed size (#811)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getMySpots.mockResolvedValue([]);
  });

  it('names every size, with no count chip', async () => {
    getSpot.mockResolvedValue(activeSpot(['SEDAN', 'SUV', 'VAN']));
    renderWithProviders(<SpotDetailScreen />);

    expect(await screen.findByText('Panelvan')).toBeTruthy();
    expect(screen.getByText('Sedan')).toBeTruthy();
    expect(screen.getByText('SUV')).toBeTruthy();
    expect(screen.queryByText('+1')).toBeNull();
    expect(screen.queryByText('Tüm araçlar')).toBeNull();
  });

  // "Yasal görünüyor" is no more than the word of the driver who shared the spot.
  it.each(['LEGAL', 'UNCERTAIN'] as const)('says below the legal look %s that it is no guarantee', async (legalStatus) => {
    getSpot.mockResolvedValue({ ...activeSpot(['SEDAN']), legalStatus });
    renderWithProviders(<SpotDetailScreen />);

    expect(await screen.findByText('Topluluk bildirimi — garanti değildir.')).toBeTruthy();
  });
});
