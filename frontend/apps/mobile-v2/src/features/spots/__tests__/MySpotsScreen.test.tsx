import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { FlatList } from 'react-native';
import type { Spot } from '@parkio/types';
import { parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockFocus: {
  blurAfterFocus: boolean;
  focus?: () => (() => void) | void;
  blur?: (() => void) | void;
} = { blurAfterFocus: false };

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (effect: () => (() => void) | void) => {
      useEffect(() => {
        mockFocus.focus = effect;
        const cleanup = effect();
        mockFocus.blur = cleanup;
        if (mockFocus.blurAfterFocus) cleanup?.();
        return cleanup ?? undefined;
      }, [effect]);
    },
  };
});

jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpotMediaAccessUrl: jest.fn() },
}));

import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getPhotoUrl = parkingApi.getSpotMediaAccessUrl as jest.Mock;

function spot(index: number): Spot {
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
    status: 'EXPIRED',
    expiresAt: '2026-12-04T12:00:00Z',
    createdAt: new Date(Date.UTC(2026, 11, 4, 10, index)).toISOString(),
    updatedAt: '2026-12-04T10:00:00Z',
    ownerUserId: '0b8f6c3a-0000-4000-8000-0000000000aa',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

const SPOTS = Array.from({ length: 40 }, (_, index) => spot(index));

function showRows(ids: string[]) {
  const list = screen.UNSAFE_getByType(FlatList);
  act(() => {
    list.props.onViewableItemsChanged({
      viewableItems: ids.map((key) => ({ key, isViewable: true })),
      changed: [],
    });
  });
}

describe('MySpotsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocus.blurAfterFocus = false;
    getMySpots.mockResolvedValue(SPOTS);
    getPhotoUrl.mockResolvedValue({ accessUrl: 'https://example.test/photo.jpg' });
  });

  it('says how reliable a spot is as a percentage, not as the owner’s trust score', async () => {
    getMySpots.mockResolvedValue([{ ...SPOTS[39], confidenceScore: 0.8 }]);
    renderWithProviders(<MySpotsScreen />);
    expect(await screen.findByText('Yer güvenilirliği: %80')).toBeOnTheScreen();
    expect(screen.queryByText(/Güven puanı/)).toBeNull();
  });

  it('asks for photo links only for the rows on screen', async () => {
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    showRows([SPOTS[39].id, SPOTS[38].id, SPOTS[37].id]);
    await waitFor(() => expect(getPhotoUrl).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(getPhotoUrl).toHaveBeenCalledTimes(3);
  });

  it('asks for the small copy of each row photo', async () => {
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    showRows([SPOTS[39].id]);
    await waitFor(() => expect(getPhotoUrl).toHaveBeenCalledTimes(1));
    expect(getPhotoUrl).toHaveBeenCalledWith(SPOTS[39].id, expect.objectContaining({ variant: 'small' }));
  });

  it('asks for no photo links while another tab is shown', async () => {
    mockFocus.blurAfterFocus = true;
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    showRows([SPOTS[39].id]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getPhotoUrl).not.toHaveBeenCalled();
  });

  it('loads the list again when the tab is shown again', async () => {
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    expect(getMySpots).toHaveBeenCalledTimes(1);
    act(() => mockFocus.blur?.());
    act(() => {
      mockFocus.blur = mockFocus.focus?.();
    });
    await waitFor(() => expect(getMySpots).toHaveBeenCalledTimes(2));
  });

  it('does not restart a load that is running when the tab is shown again', async () => {
    renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    let finish: (value: Spot[]) => void = () => {};
    const aborted: boolean[] = [];
    getMySpots.mockImplementation(({ signal }: { signal?: AbortSignal } = {}) => {
      const index = aborted.push(false) - 1;
      signal?.addEventListener('abort', () => (aborted[index] = true));
      return new Promise((resolve) => (finish = resolve));
    });
    fireEvent(screen.UNSAFE_getByType(FlatList), 'refresh');
    await waitFor(() => expect(getMySpots).toHaveBeenCalledTimes(2));
    for (let i = 0; i < 3; i += 1) {
      act(() => mockFocus.blur?.());
      act(() => {
        mockFocus.blur = mockFocus.focus?.();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(getMySpots).toHaveBeenCalledTimes(2);
    expect(aborted).toEqual([false]);
    await act(async () => finish(SPOTS));
  });

  it('shows the pull spinner only for a pull', async () => {
    const { queryClient } = renderWithProviders(<MySpotsScreen />);
    await screen.findByText('Synthetic street 39');
    let finish: (value: Spot[]) => void = () => {};
    getMySpots.mockImplementation(() => new Promise((resolve) => (finish = resolve)));

    act(() => {
      void queryClient.refetchQueries();
    });
    await waitFor(() => expect(getMySpots).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.UNSAFE_getByType(FlatList).props.refreshing).toBe(false);
    await act(async () => finish(SPOTS));

    fireEvent(screen.UNSAFE_getByType(FlatList), 'refresh');
    await waitFor(() => expect(screen.UNSAFE_getByType(FlatList).props.refreshing).toBe(true));
    await act(async () => finish(SPOTS));
    await waitFor(() => expect(screen.UNSAFE_getByType(FlatList).props.refreshing).toBe(false));
  });
});
