import { fireEvent } from '@testing-library/react-native';
import {
  NetworkError,
  NotFoundError,
  RateLimitError,
  ServerError,
  ValidationError,
} from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const mockParams = jest.fn(() => ({ id: mockSpotId }));
const mockSpotQuery = jest.fn();
const mockPhotoKeys: string[] = [];
const mockRefetchMySpots = jest.fn();
const mockMySpots = jest.fn((): unknown[] => []);
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: mockReplace, canGoBack: () => mockCanGoBack() }),
}));

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return {
    ...actual,
    useQuery: (options: { queryKey: readonly unknown[] }) => {
      const key = options.queryKey.join('/');
      if (key.includes('/media-access-url')) {
        mockPhotoKeys.push(key);
        return { data: undefined };
      }
      if (key.endsWith('/own')) return { data: undefined, refetch: jest.fn() };
      if (key.endsWith('/vehicle')) return { data: undefined };
      if (key.includes('my-spots')) return { data: mockMySpots(), refetch: mockRefetchMySpots };
      if (key.includes('sessions/active')) return { data: null, isPending: false };
      if (key.includes('cases-about-me')) return { data: undefined };
      return mockSpotQuery(options);
    },
  };
});

jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    SpotActions: ({ onClaimed }: { onClaimed?: () => void }) => (
      <Pressable onPress={() => onClaimed?.()}>
        <Text>mock-claim</Text>
      </Pressable>
    ),
  };
});
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => {
  const { Text } = jest.requireActual('react-native');
  return { ActiveParkingSessionBanner: () => <Text>mock-active-session</Text> };
});

import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const body = (code: string) => ({
  code,
  message: code,
  traceId: 'trace-test',
  timestamp: '2026-11-30T10:00:00Z',
});

function failed(error: unknown, refetch = jest.fn()) {
  return {
    data: undefined,
    isError: true,
    error,
    isLoading: false,
    isPending: false,
    fetchStatus: 'idle',
    refetch,
  };
}

/** #683 (MAP-13): every error used to read "Bu yer artık mevcut değil." with no retry. */
describe('SpotDetailScreen load states', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({ id: mockSpotId });
    mockSpotQuery.mockReset();
  });

  it('keeps "no longer exists" for a 404', () => {
    mockSpotQuery.mockReturnValue(failed(new NotFoundError(body('SPOT_NOT_FOUND'))));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Bu yer artık mevcut değil.')).toBeTruthy();
    expect(queryByText('Tekrar deneyin')).toBeNull();
  });

  it('says the spot could not be loaded on a server error, and retries', () => {
    const refetch = jest.fn();
    mockSpotQuery.mockReturnValue(failed(new ServerError(503, body('SERVICE_UNAVAILABLE')), refetch));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Bu yer şu anda yüklenemedi.')).toBeTruthy();
    expect(queryByText('Bu yer artık mevcut değil.')).toBeNull();
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says to wait on a rate limit', () => {
    mockSpotQuery.mockReturnValue(failed(new RateLimitError(body('RATE_LIMITED'))));
    const { getByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Çok fazla istek gönderildi. Biraz bekleyip tekrar deneyin.')).toBeTruthy();
    expect(getByText('Tekrar deneyin')).toBeTruthy();
  });

  it('says the device is offline when the server cannot be reached', () => {
    mockSpotQuery.mockReturnValue(failed(new NetworkError()));
    const { getByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
  });

  it('says the device is offline instead of loading forever while the query is paused', () => {
    mockSpotQuery.mockReturnValue({
      data: undefined,
      isError: false,
      error: null,
      isLoading: false,
      isPending: true,
      fetchStatus: 'paused',
      refetch: jest.fn(),
    });
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
    expect(queryByText('Bu yer artık mevcut değil.')).toBeNull();
  });

  it('says the link is invalid when the client refuses the id', () => {
    mockParams.mockReturnValue({ id: 'nearby' });
    mockSpotQuery.mockReturnValue(failed(new ValidationError(400, body('INVALID_PATH_ID'))));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Bu bağlantı geçersiz.')).toBeTruthy();
    expect(queryByText('Tekrar deneyin')).toBeNull();
  });

  it('says the link is invalid for a missing id', () => {
    mockParams.mockReturnValue({ id: '' });
    mockSpotQuery.mockReturnValue({
      data: undefined,
      isError: false,
      error: null,
      isLoading: false,
      isPending: true,
      fetchStatus: 'idle',
      refetch: jest.fn(),
    });
    const { getByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByText('Bu bağlantı geçersiz.')).toBeTruthy();
  });

  // The query keeps its last data when a later poll fails.
  describe('after the spot was shown', () => {
    const shown = {
      id: mockSpotId,
      mediaId: '0b8f6c3a-0000-4000-8000-000000000002',
      latitude: 38.4192,
      longitude: 27.1287,
      addressText: 'Konak',
      description: null,
      manualLocationEdited: false,
      suitableVehicleTypes: ['SEDAN'],
      parkingContext: 'STREET_PARKING',
      legalStatus: 'LEGAL',
      violationReasons: [],
      status: 'ACTIVE',
      expiresAt: '2099-12-04T12:00:00Z',
      createdAt: '2026-12-04T10:00:00Z',
      updatedAt: '2026-12-04T10:00:00Z',
    };
    const failedPoll = (error: unknown) => ({ ...failed(error), data: shown });
    afterEach(() => {
      mockMySpots.mockReturnValue([]);
      mockRefetchMySpots.mockClear();
    });

    it('stops showing it as free once it is gone', () => {
      mockSpotQuery.mockReturnValue(failedPoll(new NotFoundError(body('SPOT_NOT_FOUND'))));
      const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
      expect(getByText('Bu yer artık mevcut değil.')).toBeTruthy();
      expect(queryByText('Aktif')).toBeNull();
    });

    it.each([
      ['a server error', new ServerError(503, body('SERVICE_UNAVAILABLE'))],
      ['no connection', new NetworkError()],
    ])('keeps it after %s', (_reason, error) => {
      mockSpotQuery.mockReturnValue(failedPoll(error));
      const { getByText } = renderWithProviders(<SpotDetailScreen />);
      expect(getByText('Aktif')).toBeTruthy();
    });

    it('shows the original photo, not the small copy', () => {
      mockPhotoKeys.length = 0;
      mockSpotQuery.mockReturnValue({ ...failed(null), isError: false, error: null, data: shown });
      renderWithProviders(<SpotDetailScreen />);
      expect(mockPhotoKeys.length).toBeGreaterThan(0);
      expect(mockPhotoKeys.every((key) => key.endsWith('/media-access-url/original'))).toBe(true);
    });

    it('tells the claimer they parked here, not that the spot is gone', () => {
      mockSpotQuery.mockReturnValue({ ...failed(null), isError: false, error: null, data: shown });
      const { getByText, queryByText, rerender } = renderWithProviders(<SpotDetailScreen />);
      fireEvent.press(getByText('mock-claim'));
      mockSpotQuery.mockReturnValue(failedPoll(new NotFoundError(body('SPOT_NOT_FOUND'))));
      rerender(<SpotDetailScreen />);
      expect(queryByText('Bu yer artık mevcut değil.')).toBeNull();
      expect(getByText('Buraya park ettiniz.')).toBeTruthy();
      expect(getByText('mock-active-session')).toBeTruthy();
    });

    it('stops polling a spot that is gone, but not one that failed to load', () => {
      mockSpotQuery.mockReturnValue(failedPoll(new NotFoundError(body('SPOT_NOT_FOUND'))));
      renderWithProviders(<SpotDetailScreen />);
      const { refetchInterval } = mockSpotQuery.mock.calls.at(-1)[0] as {
        refetchInterval: (query: { state: { error: unknown } }) => number | false;
      };
      expect(refetchInterval({ state: { error: new NotFoundError(body('SPOT_NOT_FOUND')) } })).toBe(false);
      expect(refetchInterval({ state: { error: new NetworkError() } })).toBe(30_000);
      expect(refetchInterval({ state: { error: null } })).toBe(30_000);
    });

    it('shows the owner their own record, and loads it again', () => {
      mockMySpots.mockReturnValue([
        { ...shown, status: 'FILLED', confidenceScore: 50, verificationCount: 0, filledReportCount: 0 },
      ]);
      mockSpotQuery.mockReturnValue(failedPoll(new NotFoundError(body('SPOT_NOT_FOUND'))));
      const { queryByText } = renderWithProviders(<SpotDetailScreen />);
      expect(queryByText('Bu yer artık mevcut değil.')).toBeNull();
      expect(queryByText('Aktif')).toBeNull();
      expect(mockRefetchMySpots).toHaveBeenCalledTimes(1);
    });

    // MB-27: "14:32" for a spot of last week, as if it had been shared today.
    it('gives the day of a spot that is not from today, and only the time of one that is', () => {
      const answered = (at: string) => ({
        ...failed(null),
        isError: false,
        error: null,
        data: { ...shown, status: 'VERIFIED', createdAt: at, updatedAt: at },
      });
      mockSpotQuery.mockReturnValue(answered('2026-07-10T11:32:00Z'));
      const view = renderWithProviders(<SpotDetailScreen />);
      expect(view.getAllByText(/^10\.07\.2026\D+\d{2}:32$/)).toHaveLength(2);

      mockSpotQuery.mockReturnValue(answered(new Date().toISOString()));
      view.rerender(<SpotDetailScreen />);
      expect(view.getAllByText(/^\d{2}:\d{2}$/)).toHaveLength(2);
    });
  });

  // #683 review: the error states offer a retry, and a way back.
  it.each([
    ['a server error', new ServerError(503, body('SERVICE_UNAVAILABLE'))],
    ['a rate limit', new RateLimitError(body('RATE_LIMITED'))],
    ['no connection', new NetworkError()],
  ])('offers a visible back action after %s', (_reason, error) => {
    mockBack.mockClear();
    mockSpotQuery.mockReturnValue(failed(error));
    const { getByLabelText } = renderWithProviders(<SpotDetailScreen />);
    fireEvent.press(getByLabelText('Geri'));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  // #723: a spot link that opened the app has nothing to go back to, so Back opens the map.
  describe('after a cold-start deep link', () => {
    beforeEach(() => {
      mockCanGoBack.mockReturnValue(false);
      mockBack.mockClear();
      mockReplace.mockClear();
    });
    afterEach(() => mockCanGoBack.mockReturnValue(true));

    it('goes to the map from a spot that no longer exists', () => {
      mockSpotQuery.mockReturnValue(failed(new NotFoundError(body('SPOT_NOT_FOUND'))));
      const { getByText } = renderWithProviders(<SpotDetailScreen />);
      fireEvent.press(getByText('Geri'));
      expect(mockReplace).toHaveBeenCalledWith('/(main)/(tabs)/map');
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('goes to the map from a spot that could not be loaded', () => {
      mockSpotQuery.mockReturnValue(failed(new ServerError(503, body('SERVICE_UNAVAILABLE'))));
      const { getByLabelText } = renderWithProviders(<SpotDetailScreen />);
      fireEvent.press(getByLabelText('Geri'));
      expect(mockReplace).toHaveBeenCalledWith('/(main)/(tabs)/map');
      expect(mockBack).not.toHaveBeenCalled();
    });
  });
});
