import { useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ServerError, NotFoundError } from '@parkio/api-client';
import type { MunicipalFacility, RoadsideSegment } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { parkingApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { MunicipalFacilityDetailScreen } from '../MunicipalFacilityDetailScreen';

const mockId = '70db58f2-4cca-4010-9315-fa46b30fba1e';

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: false },
  },
}));
jest.mock('expo-router', () => ({
  Redirect: () => null,
  useFocusEffect: () => undefined,
  useLocalSearchParams: () => ({ id: mockId }),
  useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true, push: jest.fn() }),
}));
jest.mock('@/services/api', () => ({ parkingApi: { getMunicipalFacility: jest.fn() }, placesApi: {} }));

const ownAnswer = parkingApi.getMunicipalFacility as jest.Mock;
const refused = (code: string) => ({ code, message: 'x', traceId: 't', timestamp: '2026-12-24T09:00:00Z' });
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

/** As both the list and the page of the server send it. */
function carPark(free: number, readAt: number): MunicipalFacility {
  return {
    id: mockId,
    displayName: 'Konak Otopark',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Konak, İzmir',
    latitude: 38.4237,
    longitude: 27.1428,
    capacityTotal: 59,
    availableSpaces: free,
    occupiedSpaces: 59 - free,
    freshness: 'LIVE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'IZUM',
    lastUpdatedAt: new Date(readAt).toISOString(),
    contributingSourceKeys: ['izmir-izum-otoparklar'],
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: 'izmir-izum-otoparklar',
    availabilityFreshness: 'LIVE',
    availabilityObservationTimestamp: new Date(readAt).toISOString(),
  };
}

const area = (index: number) => ({ lat: 38.42 + index / 100, lng: 27.14, radiusMeters: 1_000 });

/** The lists that the map under the page holds: each with its age and the free places it knew. */
const lists =
  (...known: { minutesOld: number; free: number }[]) =>
  (client: QueryClient) =>
    known.forEach(({ minutesOld, free }, index) => {
      const at = minutesAgo(minutesOld);
      client.setQueryData(
        parkingKeys.municipalNearby(area(index)),
        {
          facilities: [{ ...carPark(1, at), id: 'another', displayName: 'Başka Otopark' }, carPark(free, at)],
          roadsidePublished: true,
        },
        { updatedAt: at },
      );
    });

function open(fill: (client: QueryClient) => void) {
  function Page() {
    const client = useQueryClient();
    useState(() => fill(client));
    return <MunicipalFacilityDetailScreen />;
  }
  return renderWithProviders(<Page />);
}

/** An answer is there after the first timer, and reaches the page with a timer that it starts then. */
const answered = () =>
  act(async () => {
    for (let timer = 0; timer < 2; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
const free = (count: number) => screen.queryByLabelText(`Boş yer: ${count}`);

/** PF-11: the list had everything, and the page showed grey bars for as long as its own request took. */
describe('a car park opened from the list or the map', () => {
  beforeEach(() => {
    ownAnswer.mockReset().mockReturnValue(new Promise(() => undefined));
    useAuthStore.setState({ status: 'authenticated', user: { id: 'u1' } as never });
  });
  afterEach(() => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    jest.restoreAllMocks();
  });

  it('shows the record of the newest list at once, and asks for its own', async () => {
    open(lists({ minutesOld: 4, free: 11 }, { minutesOld: 0, free: 12 }, { minutesOld: 3, free: 13 }));

    expect(screen.getByRole('header', { name: 'Konak Otopark' })).toBeOnTheScreen();
    expect(free(12)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Yükleniyor…')).not.toBeOnTheScreen();
    await answered();
    expect(ownAnswer).toHaveBeenCalledTimes(1);
  });

  it('puts its own answer in the place of that record', async () => {
    ownAnswer.mockResolvedValue(carPark(7, Date.now()));
    open(lists({ minutesOld: 1, free: 12 }));

    await answered();
    expect(free(7)).toBeOnTheScreen();
    expect(free(12)).not.toBeOnTheScreen();
  });

  it('gives the numbers of an old list with their age, not as if they came now', () => {
    open(lists({ minutesOld: 40, free: 12 }));

    expect(screen.getByRole('header', { name: 'Konak Otopark' })).toBeOnTheScreen();
    expect(screen.getByText('40 dk önce güncellendi')).toBeOnTheScreen();
    expect(free(12)).not.toBeOnTheScreen();
  });

  it('keeps the record when its own request fails, says so each time, and offers another try', async () => {
    const said = listenOnIos();
    const failure = 'Bu otopark yenilenemedi. Gösterilen doluluk güncel olmayabilir.';
    ownAnswer.mockRejectedValue(new ServerError(503, refused('SERVICE_UNAVAILABLE')));
    open(lists({ minutesOld: 1, free: 12 }));

    await answered();
    expect(screen.getByText(failure)).toBeOnTheScreen();
    expect(free(12)).toBeOnTheScreen();
    expect(said()).toEqual([failure]);

    fireEvent.press(screen.getByText('Tekrar dene'));
    await answered();
    expect(ownAnswer).toHaveBeenCalledTimes(2);
    expect(said()).toEqual([failure, failure]);

    ownAnswer.mockResolvedValue(carPark(7, Date.now()));
    fireEvent.press(screen.getByText('Tekrar dene'));
    await answered();
    expect(free(7)).toBeOnTheScreen();
    expect(screen.queryByText(failure)).not.toBeOnTheScreen();
  });

  it('still says of a car park that it is gone, although the list had it', async () => {
    const said = listenOnIos();
    ownAnswer.mockRejectedValue(new NotFoundError(refused('RESOURCE_NOT_FOUND')));
    open(lists({ minutesOld: 1, free: 12 }));

    await answered();
    expect(screen.getByText('Tesis bulunamadı')).toBeOnTheScreen();
    expect(free(12)).not.toBeOnTheScreen();
    expect(said()).toEqual(['Tesis bulunamadı']);
  });

  it('stays gone when a later request fails in another way, until an answer comes', async () => {
    const said = listenOnIos();
    ownAnswer.mockRejectedValue(new NotFoundError(refused('RESOURCE_NOT_FOUND')));
    const { queryClient } = open(lists({ minutesOld: 1, free: 12 }));
    await answered();
    const again = async () => {
      act(() => void queryClient.refetchQueries({ queryKey: parkingKeys.municipalFacility(mockId) }).catch(() => undefined));
      await answered();
    };

    const down = new ServerError(503, refused('SERVICE_UNAVAILABLE'));
    ownAnswer.mockRejectedValue(down);
    await again();
    expect(ownAnswer).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Tesis bulunamadı')).toBeOnTheScreen();
    expect(free(12)).not.toBeOnTheScreen();
    expect(said()).toEqual(['Tesis bulunamadı']);

    ownAnswer.mockResolvedValue(carPark(7, Date.now()));
    await again();
    expect(free(7)).toBeOnTheScreen();
    expect(said()).toEqual(['Tesis bulunamadı', 'İçerik yüklendi.']);
    ownAnswer.mockRejectedValue(down);
    await again();
    expect(free(7)).toBeOnTheScreen();
  });

  it('shows a street car park from the list of its own', () => {
    const street: RoadsideSegment = {
      id: mockId,
      displayName: 'Örnek Sokak',
      district: 'KONAK',
      neighborhood: 'ALSANCAK',
      address: 'Örnek adres',
      latitude: 38.42,
      longitude: 27.14,
      capacityTotal: 24,
      availableSpaces: null,
      sourceAgeClassification: null,
      attribution: null,
      legalStatusUnknown: true,
      updatedAt: '2026-12-01T03:00:00Z',
      sourceListDate: '2026-11-25',
    };
    open((client) => client.setQueryData(parkingKeys.roadsideNearby(area(0)), [street]));

    expect(screen.getByRole('header', { name: 'Örnek Sokak' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Toplam kapasite: 24')).toBeOnTheScreen();
  });

  it('starts empty when no list has it, as after a link', () => {
    open(() => undefined);
    expect(screen.getByLabelText('Yükleniyor…')).toBeOnTheScreen();
  });

  describe('that no list has', () => {
    const FAILED = 'Tesis yüklenemedi';
    const failed = () => new ServerError(503, refused('SERVICE_UNAVAILABLE'));
    let said: () => string[];
    beforeEach(() => {
      said = listenOnIos();
      ownAnswer.mockImplementation(async () => Promise.reject(failed()));
    });

    /** As its timer does, and coming back to the app. */
    async function askAgain(client: QueryClient) {
      act(() => void client.refetchQueries({ queryKey: parkingKeys.municipalFacility(mockId) }).catch(() => undefined));
      await answered();
    }

    it('says once that it did not load, keeps that while it asks again, and says when it has come', async () => {
      const { queryClient } = open(() => undefined);
      await answered();
      expect(screen.getByText(FAILED)).toBeOnTheScreen();
      expect(liveRegionOf(screen.getByText(FAILED))).not.toBeNull();

      let refuse: (error: unknown) => void = () => undefined;
      ownAnswer.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
      await askAgain(queryClient);
      expect(screen.getByText(FAILED)).toBeOnTheScreen();
      await act(async () => refuse(failed()));
      await answered();
      expect(said()).toEqual([FAILED]);

      ownAnswer.mockResolvedValue(carPark(7, Date.now()));
      await askAgain(queryClient);
      expect(free(7)).toBeOnTheScreen();
      expect(said()).toEqual([FAILED, 'İçerik yüklendi.']);
    });

    it('says it again when "Tekrar dene" brings no more', async () => {
      open(() => undefined);
      await answered();
      let refuse: (error: unknown) => void = () => undefined;
      ownAnswer.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
      fireEvent.press(screen.getByText('Tekrar dene'));
      await answered();
      expect(screen.getByLabelText('Yükleniyor…')).toBeOnTheScreen();
      await act(async () => refuse(failed()));
      await answered();
      expect(said()).toEqual([FAILED, FAILED]);
    });

    it('says once that it does not exist, also after asking again', async () => {
      ownAnswer.mockImplementation(async () => Promise.reject(new NotFoundError(refused('RESOURCE_NOT_FOUND'))));
      const { queryClient } = open(() => undefined);
      await answered();
      expect(said()).toEqual(['Tesis bulunamadı']);

      ownAnswer.mockReturnValue(new Promise(() => undefined));
      await askAgain(queryClient);
      expect(screen.getByText('Tesis bulunamadı')).toBeOnTheScreen();
      expect(said()).toEqual(['Tesis bulunamadı']);
    });
  });
});
