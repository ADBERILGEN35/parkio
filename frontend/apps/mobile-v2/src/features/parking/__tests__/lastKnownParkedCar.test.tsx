import { useEffect, type ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import type { LocationState } from '@/features/map/hooks';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { formatMoment } from '@/lib/time';
import { QueryProvider } from '@/providers/QueryProvider';
import * as api from '@/services/api';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import SessionRestoreScreen from '../../../../app/session-restore';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import { ParkHereStartControl } from '../ParkHereStartControl';
import { ParkedCarBar } from '../ParkedCarBar';
import { __resetParkedCarCopyForTests, useParkedCarCopyStore } from '../parkedCarCopy';
import { useActiveParkingSession } from '../useActiveParkingSession';
import { useParkHereAtTarget, type ParkHereAtTargetInput } from '../useParkHereAtTarget';

jest.mock('expo-router', () => ({ Redirect: () => null }));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('@/services/auth', () => ({ retrySessionRestore: jest.fn(), signOut: jest.fn() }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/services/api', () => ({
  parkingApi: {
    getActiveParkingSession: jest.fn(),
    startParkingSession: jest.fn(),
    getParkingSessionLifecycleConfig: jest.fn(() => new Promise(() => undefined)),
  },
  placesApi: { recordRecentParking: jest.fn(async () => undefined) },
}));

const KEY = 'parkio.parkedCar.v1';
const LAST_KNOWN = 'Son bilinen bilgi, çevrimdışı';
const askServer = api.parkingApi.getActiveParkingSession as jest.Mock;
const startOnServer = api.parkingApi.startParkingSession as jest.Mock;
const openURL = Linking.openURL as jest.Mock;

const RUNNING = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: new Date(Date.now() - 65 * 60_000).toISOString(),
  endedAt: null,
  latitude: 38.4237,
  longitude: 27.1428,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
};
const COPY = {
  userId: 'user-a',
  sessionId: RUNNING.id,
  latitude: RUNNING.latitude,
  longitude: RUNNING.longitude,
  startedAt: RUNNING.startedAt,
  placeName: 'Konak Katlı Otopark',
};

/** A new start of the app: its own providers, and what the keystore holds. */
async function startApp(ui: ReactElement, stored: object | null = COPY) {
  __resetParkedCarCopyForTests();
  if (stored) await SecureStore.setItemAsync(KEY, JSON.stringify(stored));
  else await SecureStore.deleteItemAsync(KEY);
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 393, height: 852 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <QueryProvider>{ui}</QueryProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  await act(async () => undefined);
}

const signedIn = () =>
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'user-a', email: 'a@example.test', displayName: 'A', roles: ['USER'] } as never,
  });

const location: LocationState = {
  status: 'granted',
  canAskAgain: true,
  getCanAskAgain: () => true,
  position: null,
  accuracy: null,
  getAccuracy: () => null,
  requestPermission: async () => true,
  request: async () => null,
  refresh: async () => null,
};

describe('the parked car when the server cannot be reached', () => {
  let client: QueryClient;
  /** Reads the record as the screens do, and hands the cache to the test. */
  function Record() {
    client = useQueryClient();
    useActiveParkingSession();
    return null;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    openURL.mockResolvedValue(true);
    onlineManager.setOnline(true);
    signedIn();
  });

  afterEach(() => onlineManager.setOnline(true));

  describe('at a start in a garage, before the session is back', () => {
    beforeEach(async () => {
      await tokenStorage.persistSession({ accessToken: 'x', refreshToken: 'y', userId: 'user-a' });
      useAuthStore.setState({ status: 'restorePending', user: null });
    });

    it('says where the car is, since when, and that this is the last known information', async () => {
      await startApp(<SessionRestoreScreen />);

      expect(await screen.findByText(LAST_KNOWN)).toBeOnTheScreen();
      expect(screen.getByText('Konak Katlı Otopark')).toBeOnTheScreen();
      const since = formatMoment(RUNNING.startedAt, Date.now(), 'tr');
      expect(screen.getByText(`Başlangıç: ${since}`)).toBeOnTheScreen();
      // The page still says why it waits, and nothing here changes the record.
      expect(screen.getByText('Oturumunuz açılmayı bekliyor')).toBeOnTheScreen();
      expect(screen.getAllByRole('button').map((button) => button.props.accessibilityLabel)).toEqual([
        'Haritada aç',
        'Tekrar dene',
        'Çıkış yapın',
      ]);
      expect(askServer).not.toHaveBeenCalled();
    });

    it('opens the place in the maps app, which can work without a network', async () => {
      const platform = jest.replaceProperty(Platform, 'OS', 'android');
      try {
        await startApp(<SessionRestoreScreen />);
        fireEvent.press(await screen.findByRole('button', { name: 'Haritada aç' }));
        await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
        expect(openURL.mock.calls[0][0]).toMatch(/^geo:38\.4237,27\.1428/);
      } finally {
        platform.restore();
      }
    });

    it.each([
      ['no car was parked', null],
      ['the car is another account’s', { ...COPY, userId: 'user-b' }],
    ])('says nothing of a car when %s', async (_case, stored) => {
      await startApp(<SessionRestoreScreen />, stored);
      expect(screen.getByText('Oturumunuz açılmayı bekliyor')).toBeOnTheScreen();
      expect(screen.queryByText(LAST_KNOWN)).toBeNull();
    });
  });

  describe('on the map', () => {
    it('shows the last known place while offline, and the record itself once the server answers', async () => {
      onlineManager.setOnline(false);
      askServer.mockResolvedValue(RUNNING);
      await startApp(<ActiveParkingSessionBanner />);

      expect(await screen.findByText(LAST_KNOWN)).toBeOnTheScreen();
      // It loads by itself when the network is back, and ending the record needs the server.
      expect(screen.getAllByRole('button')).toHaveLength(1);

      act(() => onlineManager.setOnline(true));
      expect(await screen.findByRole('button', { name: 'Ayrıldım' })).toBeOnTheScreen();
      expect(screen.queryByText(LAST_KNOWN)).toBeNull();
    });

    it('goes with the answer that there is none', async () => {
      onlineManager.setOnline(false);
      askServer.mockResolvedValue(null);
      await startApp(<ActiveParkingSessionBanner />);
      expect(await screen.findByText(LAST_KNOWN)).toBeOnTheScreen();

      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.queryByText(LAST_KNOWN)).not.toBeOnTheScreen());
      await waitFor(async () => expect(await SecureStore.getItemAsync(KEY)).toBeNull());
    });

    it('stays after a request that failed, also while the next one is on its way', async () => {
      askServer.mockRejectedValue(new NetworkError());
      await startApp(<ActiveParkingSessionBanner />);
      const retry = await screen.findByRole('button', { name: 'Tekrar dene' });
      expect(screen.getByText(LAST_KNOWN)).toBeOnTheScreen();

      askServer.mockReturnValue(new Promise(() => undefined));
      fireEvent.press(retry);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeBusy());
      expect(screen.getByText(LAST_KNOWN)).toBeOnTheScreen();
    });

    it('says nothing of "offline" while the first request is on its way', async () => {
      askServer.mockReturnValue(new Promise(() => undefined));
      await startApp(<ActiveParkingSessionBanner />);
      await waitFor(() => expect(useParkedCarCopyStore.getState().copy).toEqual(COPY));

      expect(screen.getByLabelText('Aktif park oturumu yükleniyor…')).toBeOnTheScreen();
      expect(screen.queryByText(LAST_KNOWN)).not.toBeOnTheScreen();
    });

    it('does not take the place of the record, and of its actions, when a later request fails', async () => {
      askServer.mockResolvedValueOnce(RUNNING).mockRejectedValue(new NetworkError());
      await startApp(
        <>
          <Record />
          <ActiveParkingSessionBanner />
        </>,
      );
      expect(await screen.findByRole('button', { name: 'Ayrıldım' })).toBeOnTheScreen();
      await act(async () => void (await client.refetchQueries({ queryKey: parkingKeys.activeSession() })));

      expect(await screen.findByTestId('active-parking-refresh-error')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Ayrıldım' })).toBeOnTheScreen();
      expect(screen.queryByText(LAST_KNOWN)).not.toBeOnTheScreen();
    });

    it('offers no second start for a car that is parked', async () => {
      onlineManager.setOnline(false);
      await startApp(
        <>
          <ActiveParkingSessionBanner />
          <ParkHereStartControl location={location} />
        </>,
      );
      expect(await screen.findByText(LAST_KNOWN)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Park ettim' })).toBeNull();
    });
  });

  it('is in the bar of the other tabs too, without a time that nobody knows', async () => {
    onlineManager.setOnline(false);
    const showOnMap = jest.fn();
    await startApp(<ParkedCarBar hidden={false} onShowOnMap={showOnMap} />);

    const bar = await screen.findByRole('button', { name: /^Aktif park, Son bilinen bilgi, çevrimdışı/ });
    expect(bar).not.toHaveTextContent(/\d:\d/);
    fireEvent.press(bar);
    expect(showOnMap).toHaveBeenCalledTimes(1);
  });

  describe('what is kept', () => {
    it('follows the answers of the server, with the address of a claimed spot', async () => {
      const spotId = '0b8f6c3a-0000-4000-8000-000000000001';
      askServer.mockResolvedValue({ ...RUNNING, parkingSource: 'COMMUNITY', spotId });
      await startApp(<Record />, null);
      client.setQueryData(parkingKeys.spot(spotId), { id: spotId, addressText: 'Kıbrıs Şehitleri Cd.' });
      await act(async () => void (await client.refetchQueries({ queryKey: parkingKeys.activeSession() })));

      await waitFor(async () =>
        expect(JSON.parse((await SecureStore.getItemAsync(KEY)) ?? 'null')).toEqual({
          ...COPY,
          placeName: 'Kıbrıs Şehitleri Cd.',
        }),
      );

      act(() => client.setQueryData(parkingKeys.activeSession(), null));
      await waitFor(async () => expect(await SecureStore.getItemAsync(KEY)).toBeNull());
    });

    it.each<[string, Partial<ParkHereAtTargetInput>, string | null]>([
      ['the place chosen from the search', { placeName: 'Konak Pier' }, 'Konak Pier'],
      [
        'the car park',
        { target: { kind: 'MUNICIPAL_FACILITY', targetId: 'facility-1', displayLabel: 'Konak Katlı Otopark' } },
        'Konak Katlı Otopark',
      ],
      ['nothing the driver did not name', {}, null],
    ])('has the name of %s, which the server is not told', async (_case, named, placeName) => {
      askServer.mockResolvedValue(null);
      startOnServer.mockResolvedValue(RUNNING);
      const starter: { park?: ReturnType<typeof useParkHereAtTarget>['start'] } = {};
      function Start() {
        const { start } = useParkHereAtTarget();
        useEffect(() => {
          starter.park = start;
        });
        return <Record />;
      }
      await startApp(<Start />, null);
      const place = { latitude: RUNNING.latitude, longitude: RUNNING.longitude };
      await act(async () => void (await starter.park?.({ ...place, ...named })));

      expect(startOnServer.mock.calls[0][0]).toEqual(place);
      await waitFor(async () =>
        expect(JSON.parse((await SecureStore.getItemAsync(KEY)) ?? 'null')).toEqual({ ...COPY, placeName }),
      );
    });

    it('is not touched by a request that fails', async () => {
      askServer.mockRejectedValue(new NetworkError());
      await startApp(<Record />);
      await waitFor(() => expect(client.isFetching()).toBe(0), { timeout: 4_000 });
      expect(await SecureStore.getItemAsync(KEY)).toBe(JSON.stringify(COPY));
    });
  });
});
