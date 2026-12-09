import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { FlatList } from 'react-native';
import type { Spot } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (effect: () => (() => void) | void) => {
      useEffect(() => effect() ?? undefined, [effect]);
    },
  };
});

jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpotMediaAccessUrl: jest.fn() },
}));

import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';

const getMySpots = parkingApi.getMySpots as jest.Mock;

function spot(index: number, status: Spot['status']): Spot {
  const id = `0b8f6c3a-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    id,
    mediaId: id,
    latitude: 38.4192,
    longitude: 27.1287,
    addressText: `Synthetic street ${index}`,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status,
    expiresAt: '2026-12-04T12:00:00Z',
    createdAt: new Date(Date.UTC(2026, 11, 4, 10, index)).toISOString(),
    updatedAt: '2026-12-04T10:00:00Z',
    ownerUserId: '0b8f6c3a-0000-4000-8000-0000000000aa',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

describe('My spots when a list is empty', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (parkingApi.getSpotMediaAccessUrl as jest.Mock).mockResolvedValue({
      accessUrl: 'https://example.test/photo.jpg',
    });
  });

  it('says that nothing matches the filter, not that the user never shared a spot', async () => {
    getMySpots.mockResolvedValue([spot(1, 'REJECTED'), spot(2, 'EXPIRED')]);
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 2');

    fireEvent.press(screen.getByText(tr['mySpots.filter.live']));

    expect(await screen.findByText(tr['mySpots.emptyFilter.title'])).toBeTruthy();
    expect(screen.queryByText(tr['mySpots.empty.title'])).toBeNull();

    fireEvent.press(screen.getByText(tr['mySpots.emptyFilter.cta']));
    expect(await screen.findByText('Synthetic street 2')).toBeTruthy();
  });

  it('still invites a first share when the user has no spot at all', async () => {
    getMySpots.mockResolvedValue([]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText(tr['mySpots.empty.title'])).toBeTruthy();
    expect(screen.getByText(tr['mySpots.empty.cta'])).toBeTruthy();
  });

  it('can be pulled to refresh while empty', async () => {
    getMySpots.mockResolvedValue([]);
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText(tr['mySpots.empty.title']);
    getMySpots.mockResolvedValue([spot(3, 'ACTIVE')]);

    const list = screen.UNSAFE_getByType(FlatList);
    await act(async () => {
      list.props.onRefresh();
    });

    await waitFor(() => expect(screen.getByText('Synthetic street 3')).toBeTruthy());
  });
});
