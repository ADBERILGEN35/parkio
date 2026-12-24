import React from 'react';
import { act, screen, waitFor } from '@testing-library/react-native';
import type { PublicSpot, VehicleType } from '@parkio/types';
import { SpotSheet } from '@/features/map/SpotSheet';
import { writeJson } from '@/services/jsonStore';
import { parkingApi, usersApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: mockSpotId }),
}));
jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpot: jest.fn() },
  usersApi: { getMyVehicle: jest.fn() },
}));
jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: null, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));
jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View>{children}</ReactNative.View>
    )),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

const getSpot = parkingApi.getSpot as jest.Mock;
const getMyVehicle = usersApi.getMyVehicle as jest.Mock;

function spot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  const now = Date.now();
  return {
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Synthetic street 1',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: false,
    createdAt: new Date(now - 5 * 60_000).toISOString(),
    expiresAt: new Date(now + 40 * 60_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

function saved(vehicleType: VehicleType | null) {
  getMyVehicle.mockResolvedValue({ vehicleType, plate: null });
}

const PLACES: [string, (shown: PublicSpot) => void][] = [
  [
    'the map sheet',
    (shown) => {
      renderWithProviders(
        <SpotSheet spot={shown} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />,
      );
    },
  ],
  [
    'the spot page',
    (shown) => {
      getSpot.mockResolvedValue(shown);
      renderWithProviders(<SpotDetailScreen />);
    },
  ],
];

/** PG-25: the phone asks for the car "to surface spots that fit", and nothing read it again. */
describe.each(PLACES)('the saved vehicle in %s', (_place, show) => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await writeJson('locale', 'tr');
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
  });

  it('says that a place for sedans is not listed for a van', async () => {
    saved('VAN');
    show(spot());
    expect(await screen.findByText('Panelvan için listelenmemiş')).toBeOnTheScreen();
  });

  it.each<[VehicleType, PublicSpot['suitableVehicleTypes'], string]>([
    ['VAN', ['SEDAN', 'SUV', 'VAN'], 'Aracınıza uygun'],
    // The profile's small car is the share form's hatchback; only "all vehicles" fits a truck (#811).
    ['SMALL_CAR', ['HATCHBACK'], 'Aracınıza uygun'],
    ['TRUCK', ['ANY'], 'Aracınıza uygun'],
    ['TRUCK', ['SEDAN', 'VAN'], 'Kamyonet için listelenmemiş'],
  ])('judges a %s by the sizes %j', async (vehicleType, suitableVehicleTypes, text) => {
    saved(vehicleType);
    show(spot({ suitableVehicleTypes }));
    expect(await screen.findByText(text)).toBeOnTheScreen();
  });

  it.each<[PublicSpot['suitableVehicleTypes'], string]>([
    [['SEDAN'], 'Not listed for Van'],
    [['VAN'], 'Fits your vehicle'],
  ])('says it in English too, for the sizes %j', async (suitableVehicleTypes, text) => {
    await writeJson('locale', 'en');
    saved('VAN');
    show(spot({ suitableVehicleTypes }));
    expect(await screen.findByText(text)).toBeOnTheScreen();
  });

  it.each<[string, VehicleType | null]>([
    ['no saved vehicle', null],
    ['a vehicle this build does not know', 'HOVERCRAFT' as VehicleType],
  ])('says nothing with %s', async (_case, vehicleType) => {
    saved(vehicleType);
    show(spot());
    await waitFor(() => expect(getMyVehicle).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByText(/Aracınıza uygun|için listelenmemiş/)).toBeNull();
  });

  it.each<[string, Partial<PublicSpot>]>([
    ['the own spot', { viewerOwnsSpot: true }],
    ['a taken spot', { status: 'FILLED' }],
  ])('neither says nor asks it for %s', async (_case, change) => {
    saved('VAN');
    show(spot(change));
    expect((await screen.findAllByText('Synthetic street 1')).length).toBeGreaterThan(0);
    await act(async () => {});
    expect(getMyVehicle).not.toHaveBeenCalled();
    expect(screen.queryByText(/için listelenmemiş/)).toBeNull();
  });
});
