import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError } from '@parkio/api-client';
import type { AuthResponse, ParkingSessionResponse } from '@parkio/types';
import {
  __stopAccountLeaveWatchForTests,
  watchAccountLeaves,
} from '@/features/auth/perUserState';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { QueryProvider } from '@/providers/QueryProvider';
import * as api from '@/services/api';
import { adoptSession, signOut } from '@/services/auth';
import { __resetSecureStoreCoordinatorForTests } from '@/services/secureStore';
import { useAuthStore } from '@/state/authStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import { __resetParkedCarCopyForTests, useParkedCarCopyStore } from '../parkedCarCopy';

const mockKeystore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: jest.fn(async (key: string) => mockKeystore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockKeystore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockKeystore.delete(key)),
}));
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('@/services/api', () => ({
  authApi: { logout: jest.fn(async () => undefined), refresh: jest.fn() },
  parkingApi: {
    getActiveParkingSession: jest.fn(),
    confirmActiveParkingSession: jest.fn(),
    // The question "still parked?" comes after a minute here.
    getParkingSessionLifecycleConfig: jest.fn(async () => ({
      confirmAfterMs: 60_000,
      reminder2AfterMs: 120_000,
      autoCompleteAfterMs: 172_800_000,
    })),
  },
}));

const readRecord = api.parkingApi.getActiveParkingSession as jest.Mock;
const confirmRecord = api.parkingApi.confirmActiveParkingSession as jest.Mock;

const CAR_OF_A: ParkingSessionResponse = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: new Date(Date.now() - 65 * 60_000).toISOString(),
  endedAt: null,
  latitude: 38.4237,
  longitude: 27.1428,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
};

const signIn = (id: string) =>
  adoptSession({
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: { id, email: `${id}@example.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true },
  } as unknown as AuthResponse);

/** The map page: only with a session, and a new one for each person. */
function MapPage() {
  const user = useAuthStore((s) => (s.status === 'authenticated' ? s.user : null));
  return user ? <ActiveParkingSessionBanner key={user.id} /> : null;
}

async function openApp() {
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 393, height: 852 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <QueryProvider>
            <MapPage />
          </QueryProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  await act(async () => undefined);
}

/** With the app's own sign-out, sign-in, cache and keystore steps. */
describe('two people, one phone', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockKeystore.clear();
    __resetSecureStoreCoordinatorForTests();
    __resetParkedCarCopyForTests();
    watchAccountLeaves();
    await signIn('user-a');
  });

  afterEach(() => __stopAccountLeaveWatchForTests());

  it.each<[string, (answer: Promise<ParkingSessionResponse>) => Promise<void>]>([
    [
      'the record that the map reads',
      async (answer) => {
        readRecord.mockReturnValueOnce(answer);
        await openApp();
      },
    ],
    [
      'the answer to "Hâlâ parkta"',
      async (answer) => {
        readRecord.mockResolvedValueOnce(CAR_OF_A);
        confirmRecord.mockReturnValueOnce(answer);
        await openApp();
        fireEvent.press(await screen.findByRole('button', { name: 'Hâlâ parkta' }));
        expect(confirmRecord).toHaveBeenCalledTimes(1);
      },
    ],
  ])('neither shows nor keeps the car of the first when the second is signed in: %s', async (_case, ask) => {
    // The server is out of reach for the second person: nothing corrects a wrong record.
    readRecord.mockRejectedValue(new NetworkError());
    let arrive: (record: ParkingSessionResponse) => void = () => undefined;
    await ask(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );

    await act(async () => void (await signOut()));
    await act(async () => signIn('user-b'));
    await act(async () => {
      arrive(CAR_OF_A);
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(screen.queryByTestId('active-parking-session')).not.toBeOnTheScreen();
    expect(useParkedCarCopyStore.getState().copy).toBeNull();
    expect([...mockKeystore.values()].join('\n')).not.toContain(String(CAR_OF_A.latitude));
  });
});
