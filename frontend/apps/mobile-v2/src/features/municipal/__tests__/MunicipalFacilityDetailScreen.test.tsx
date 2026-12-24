import type { MunicipalFacility } from '@parkio/types';
import { act, fireEvent } from '@testing-library/react-native';
import { NotFoundError, RateLimitError, ValidationError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useAuthStore } from '@/state/authStore';

const mockFacilityId = '70db58f2-4cca-4010-9315-fa46b30fba1e';
const mockMunicipalDiscovery = jest.fn(() => true);
const mockUseQuery = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);
const mockParams = jest.fn(() => ({ id: mockFacilityId }));
const mockFocusCleanups: (() => void)[] = [];

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    get features() {
      return {
        smartReturn: true,
        municipalDiscovery: mockMunicipalDiscovery(),
      };
    },
  },
}));

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return {
    ...actual,
    useQuery: (...args: unknown[]) => mockUseQuery(...args),
  };
});

jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require('react-native');
    return <Text testID="redirect">{href}</Text>;
  },
  useLocalSearchParams: () => mockParams(),
  useRouter: () => ({ back: mockBack, replace: mockReplace, canGoBack: mockCanGoBack, push: jest.fn() }),
  // Runs on mount like a focused screen; the test runs the cleanup to cover it with another one.
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = require('react');
    useEffect(() => {
      const cleanup = effect();
      if (typeof cleanup === 'function') mockFocusCleanups.push(cleanup);
      return cleanup;
    }, [effect]);
  },
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: jest.fn() }),
}));

jest.mock('expo-linking', () => ({
  canOpenURL: jest.fn(async () => true),
  openURL: jest.fn(async () => undefined),
}));

import { MunicipalFacilityDetailScreen } from '../MunicipalFacilityDetailScreen';

function makeFacility(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
  return {
    id: mockFacilityId,
    displayName: 'Konak Otopark',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Konak, İzmir',
    latitude: 38.4237,
    longitude: 27.1428,
    capacityTotal: 59,
    availableSpaces: 1,
    occupiedSpaces: 58,
    freshness: 'LIVE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'IZUM',
    lastUpdatedAt: new Date().toISOString(),
    contributingSourceKeys: ['izmir-izum-otoparklar'],
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: 'izmir-izum-otoparklar',
    availabilityFreshness: 'LIVE',
    availabilityObservationTimestamp: new Date().toISOString(),
    ...overrides,
  };
}

describe('MunicipalFacilityDetailScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMunicipalDiscovery.mockReturnValue(true);
    mockParams.mockReturnValue({ id: mockFacilityId });
    useAuthStore.setState({ status: 'authenticated', user: { id: 'u1' } as never });
  });

  afterEach(() => {
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  it('redirects anonymous users to public Explore without enabling private query', () => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    mockUseQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByTestId } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByTestId('redirect').props.children).toBe('/(public)/explore');
    const options = mockUseQuery.mock.calls[0]?.[0] as { enabled?: boolean };
    expect(options.enabled).toBe(false);
  });

  it('redirects when municipal discovery flag is off', () => {
    mockMunicipalDiscovery.mockReturnValue(false);
    mockUseQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByTestId } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByTestId('redirect').props.children).toBe('/(main)/(tabs)/map');
  });

  it('shows not-found for blank id without treating it as a network error', () => {
    mockParams.mockReturnValue({ id: '   ' });
    mockUseQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Tesis bulunamadı')).toBeTruthy();
    expect(queryByText('Tekrar dene')).toBeNull();
  });

  it('renders live İZUM detail with metrics and canonical source', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText, getAllByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getAllByText('Konak Otopark').length).toBeGreaterThan(0);
    expect(getAllByText(/İzmir Büyükşehir Belediyesi \/ İZUM/).length).toBeGreaterThan(0);
    expect(getByText('Boş yer')).toBeTruthy();
    expect(getByText('1')).toBeTruthy();
    expect(getByText('Dolu')).toBeTruthy();
    expect(getByText('58')).toBeTruthy();
    expect(getByText('Toplam kapasite')).toBeTruthy();
    expect(getByText('59')).toBeTruthy();
    expect(getByText('Konak, İzmir')).toBeTruthy();
    expect(getByText("Google Maps'te aç")).toBeTruthy();
    expect(queryByText(/osm-geofabrik/)).toBeNull();
    expect(queryByText(/izmir-izum/)).toBeNull();
    expect(queryByText('38.4237')).toBeNull();
    expect(queryByText('N/A')).toBeNull();
    expect(queryByText('Unknown')).toBeNull();
  });

  // AY-19: the name stood on a box that is no stop of its own; a reader went through label and number apart.
  it('reads every number and every fact as one, with what it is', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ operatorName: 'Örnek İşletme' }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByLabelText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    for (const name of ['Boş yer: 1', 'Dolu: 58', 'Toplam kapasite: 59', 'İşletmeci: Örnek İşletme']) {
      expect(getByLabelText(name).props.accessible).toBe(true);
    }
  });

  // M-D4: a second map on the stack, with the first one still working under it.
  it.each([
    ['goes back to the map it was opened from', true],
    ['opens the map when it was opened by a link', false],
  ])('%s', (_what, hasHistory) => {
    mockCanGoBack.mockReturnValue(hasHistory);
    mockUseQuery.mockReturnValue({
      data: makeFacility(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getAllByLabelText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    fireEvent.press(getAllByLabelText('Geri')[0]);
    expect(mockBack).toHaveBeenCalledTimes(hasHistory ? 1 : 0);
    expect(mockReplace.mock.calls).toEqual(hasHistory ? [] : [['/(main)/(tabs)/map']]);
  });

  // MM-10
  it('calls a car park without a free place full, not live', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ availableSpaces: 0, freshness: 'LIVE', availabilityFreshness: 'LIVE' }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getAllByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    // The badge, and the name of the count of taken places.
    expect(getAllByText('Dolu')).toHaveLength(2);
    expect(queryByText('Canlı')).toBeNull();
  });

  it.each(['izmir-izum-otoparklar', 'istanbul-ispark-parks'])('renders stale %s without numeric occupancy as current', (source) => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({
        availableSpaces: 17,
        contributingSourceKeys: [source],
        availabilitySource: source,
        occupiedSpaces: 42,
        freshness: 'STALE',
        availabilityFreshness: 'STALE',
      }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Güncel boş yer sayısı şu anda bilinmiyor')).toBeTruthy();
    expect(queryByText('Boş yer')).toBeNull();
  });

  it('renders static OSM without occupancy metrics', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({
        availableSpaces: null,
        occupiedSpaces: null,
        capacityTotal: 120,
        freshness: 'UNAVAILABLE',
        availabilityFreshness: 'UNAVAILABLE',
        contributingSourceKeys: ['osm-geofabrik-turkey'],
        sourceLabel: 'OpenStreetMap',
        availabilitySource: null,
      }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText, getAllByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Canlı doluluk paylaşılmıyor')).toBeTruthy();
    expect(getAllByText('OpenStreetMap').length).toBeGreaterThan(0);
    expect(queryByText('Boş yer')).toBeNull();
  });

  // DQ-8
  it.each(['UNAVAILABLE', 'STALE', 'INVALID'] as const)(
    'says how many places a car park has without a count that holds (%s)',
    (freshness) => {
      mockUseQuery.mockReturnValue({
        data: makeFacility({
          availableSpaces: null,
          occupiedSpaces: null,
          capacityTotal: 888,
          freshness,
          availabilityFreshness: freshness,
        }),
        isPending: false,
        isError: false,
        error: null,
        refetch: jest.fn(),
      });
      const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
      expect(getByText('Toplam kapasite')).toBeTruthy();
      expect(getByText('888')).toBeTruthy();
      expect(queryByText('Boş yer')).toBeNull();
    },
  );

  it('shows retry on non-404 errors', () => {
    const refetch = jest.fn();
    mockUseQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('boom'),
      refetch,
    });
    const { getByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    fireEvent.press(getByText('Tekrar dene'));
    expect(refetch).toHaveBeenCalled();
  });

  it('maps 404 to not-found', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: new NotFoundError({
        code: 'NOT_FOUND',
        message: 'missing',
        traceId: 't',
        timestamp: new Date().toISOString(),
      } as never),
      refetch: jest.fn(),
    });
    const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Tesis bulunamadı')).toBeTruthy();
    expect(queryByText('Tekrar dene')).toBeNull();
    // Opened by a link there is nothing to go back to.
    mockCanGoBack.mockReturnValue(false);
    fireEvent.press(getByText('Geri'));
    expect(mockReplace).toHaveBeenCalledWith('/(main)/(tabs)/map');
  });
  describe('load states that are not "not found" (#683)', () => {
    const body = (code: string) => ({
      code,
      message: 'Too many requests',
      traceId: 'trace-test',
      timestamp: '2026-11-30T10:00:00Z',
    });

    it('says to wait on a rate limit, in Turkish, with a retry', () => {
      const refetch = jest.fn();
      mockUseQuery.mockReturnValue({
        data: undefined,
        isPending: false,
        isError: true,
        error: new RateLimitError(body('RATE_LIMITED')),
        fetchStatus: 'idle',
        refetch,
      });
      const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
      expect(getByText('Çok fazla istek gönderildi. Biraz bekleyip tekrar deneyin.')).toBeTruthy();
      expect(queryByText('Too many requests')).toBeNull();
      fireEvent.press(getByText('Tekrar dene'));
      expect(refetch).toHaveBeenCalled();
    });

    it('says the device is offline instead of loading forever while the query is paused', () => {
      mockUseQuery.mockReturnValue({
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        fetchStatus: 'paused',
        refetch: jest.fn(),
      });
      const { getByText, queryByLabelText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
      expect(getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
      expect(getByText('Tekrar dene')).toBeTruthy();
      expect(queryByLabelText('Yükleniyor…')).toBeNull();
    });

    it('treats an id the client refused as not found', () => {
      mockParams.mockReturnValue({ id: 'nearby' });
      mockUseQuery.mockReturnValue({
        data: undefined,
        isPending: false,
        isError: true,
        error: new ValidationError(400, body('INVALID_PATH_ID')),
        fetchStatus: 'idle',
        refetch: jest.fn(),
      });
      const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
      expect(getByText('Tesis bulunamadı')).toBeTruthy();
      expect(queryByText('Tekrar dene')).toBeNull();
    });
  });
  it('shows the access restriction (#683, MAP-06)', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ accessClassification: 'PRIVATE' }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Özel')).toBeTruthy();
  });

  // DQ-4
  it('says how old the list of the city is', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({
        contributingSourceKeys: ['izelman-open-parking-facilities'],
        sourceListDate: '2022-11-28',
        availableSpaces: null,
        freshness: 'UNAVAILABLE',
        availabilityFreshness: 'UNAVAILABLE',
      }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Belediye listesi, Kasım 2022')).toBeTruthy();
  });

  it.each([
    ['OFF_STREET', 'Otopark', 1],
    ['ON_STREET', 'Cadde üzeri', 2],
  ] as const)('says the kind under its label, and at the top only for a street (%s)', (facilityType, kind, times) => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ facilityType }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getAllByText, getByLabelText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByLabelText(`Tür: ${kind}`)).toBeTruthy();
    expect(getAllByText(kind)).toHaveLength(times);
  });

  // DQ-11
  it('names the source of a street in Turkish', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ facilityType: 'ON_STREET', contributingSourceKeys: ['izelman-roadside-parking'] }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getAllByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getAllByText('İzmir Büyükşehir Belediyesi / İZELMAN (yol kenarı)')).toHaveLength(2);
  });

  // DQ-13
  it('gives the credits of the data beside its source', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByRole, getByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    fireEvent.press(getByRole('button', { name: 'Veri kaynakları ve lisanslar' }));
    expect(getByText('İzmir Büyükşehir Belediyesi Açık Veri Lisansı (CC BY 4.0)')).toBeTruthy();
  });

  // PG-22: only the drivers in front of a car park see that its row is wrong.
  it('leads to a mail to us with the name and the id of the car park in the subject', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ displayName: 'Çankaya Katlı Otoparkı' }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByRole } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    fireEvent.press(getByRole('button', { name: 'Bilgiler yanlış mı? Bize yazın' }));
    const subject = `Otopark bilgisi: Çankaya Katlı Otoparkı (${mockFacilityId})`;
    expect(jest.requireMock('expo-linking').openURL).toHaveBeenCalledWith(
      `mailto:info@parkio.dev?subject=${encodeURIComponent(subject)}`,
    );
  });

  // Product question (a). Without a type and an operator the section has nothing else in it.
  it('says when a car park is open and what the city says about paying', () => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ facilityType: 'UNKNOWN', openAroundTheClock: true, firstFreeMinutes: 15 }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByLabelText, getByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('TESİS BİLGİSİ')).toBeTruthy();
    expect(getByLabelText('Çalışma saatleri: 24 saat açık')).toBeTruthy();
    expect(getByLabelText('Ücret: İlk 15 dakika ücretsiz')).toBeTruthy();
  });

  it.each([
    ['hours', { openingHours: { opens: '08:00', closes: '20:00' } }, 2],
    ['the price', { paid: true }, 2],
    ['neither', {}, 1],
  ] as const)('repeats the age of the list under what it says: %s', (_what, terms, times) => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({ sourceListDate: '2022-11-28', ...terms }),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getAllByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getAllByText('Belediye listesi, Kasım 2022')).toHaveLength(times);
  });

  // DQ-1
  it.each([59, null])('says that a car park is closed in place of its access and occupancy (%s places)', (capacityTotal) => {
    mockUseQuery.mockReturnValue({
      data: makeFacility({
        openState: 'CLOSED',
        accessClassification: 'PUBLIC',
        capacityTotal,
        availableSpaces: null,
        occupiedSpaces: null,
        freshness: 'UNAVAILABLE',
        availabilityFreshness: 'UNAVAILABLE',
      }),
      dataUpdatedAt: Date.now(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });
    const { getByText, queryByText } = renderWithProviders(<MunicipalFacilityDetailScreen />);
    expect(getByText('Şu anda kapalı')).toBeTruthy();
    expect(queryByText('Herkese açık')).toBeNull();
    expect(queryByText('Canlı doluluk paylaşılmıyor')).toBeNull();
    // No heading without anything under it.
    for (const text of ['DOLULUK', 'Toplam kapasite', '59']) {
      expect(queryByText(text) !== null).toBe(capacityTotal !== null);
    }
  });

  // MMAP-13: an open detail never read the counts again; they only aged until hidden.
  describe('reading the counts again while open', () => {
    // The detail read; the favourite toggle reads the favourites with its own query.
    const lastOptions = () =>
      mockUseQuery.mock.calls
        .map((call) => call[0] as { queryKey: unknown[]; refetchInterval?: number | false })
        .filter((options) => JSON.stringify(options.queryKey) === JSON.stringify(parkingKeys.municipalFacility(mockFacilityId)))
        .at(-1)!;

    it('reads every minute while on top, and not behind another screen', () => {
      mockFocusCleanups.length = 0;
      mockUseQuery.mockReturnValue({ data: makeFacility(), isPending: false, isError: false, error: null, refetch: jest.fn() });
      renderWithProviders(<MunicipalFacilityDetailScreen />);
      expect(lastOptions().refetchInterval).toBe(60_000);

      act(() => {
        for (const cleanup of mockFocusCleanups.splice(0)) cleanup();
      });
      expect(lastOptions().refetchInterval).toBe(false);
    });

    it('reads again on a pull', async () => {
      const refetch = jest.fn(async () => undefined);
      mockUseQuery.mockReturnValue({ data: makeFacility(), isPending: false, isError: false, error: null, refetch });
      const { getByTestId } = renderWithProviders(<MunicipalFacilityDetailScreen />);
      const control = getByTestId('municipal-detail-scroll').props.refreshControl;
      await act(async () => {
        control.props.onRefresh();
      });
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(getByTestId('municipal-detail-scroll').props.refreshControl.props.refreshing).toBe(false);
    });
  });
});
