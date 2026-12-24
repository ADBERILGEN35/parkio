import { useEffect, type ComponentType } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AuthResponse, ParkingCandidate, PublicSpot, SmartReturnSettings } from '@parkio/types';
import { meKeys } from '@/data/keys';
import { RecommendationCard } from '@/features/smart-parking-assistant/RecommendationCard';
import { useSmartReturnMutations } from '@/features/smart-return/useSmartReturn';
import { SpotActions } from '@/features/spots/SpotActions';
import { WithdrawSpotButton } from '@/features/spots/WithdrawSpotButton';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { QueryProvider } from '@/providers/QueryProvider';
import { adoptSession, signOut } from '@/services/auth';
import { __resetSecureStoreCoordinatorForTests } from '@/services/secureStore';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayReply,
  type GatewayRequest,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { ThemeProvider } from '@/theme/ThemeProvider';
import LoginScreen from '../../../../app/(auth)/login';
import PreferencesScreen from '../../../../app/(main)/profile/preferences';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

const mockKeystore = new Map<string, string>();
const mockToast = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: jest.fn(async (key: string) => mockKeystore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockKeystore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockKeystore.delete(key)),
}));
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (message: string) => mockToast(message) }),
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({ status: 'granted', position: null, accuracy: null, request: jest.fn(), refresh: jest.fn() }),
}));

type Person = 'user-a' | 'user-b';

const sessionOf = (id: Person) =>
  ({
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: { id, email: `${id}@example.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true },
  }) as unknown as AuthResponse;

const senderOf = (request: GatewayRequest): Person =>
  request.authorization === 'Bearer access-user-a' ? 'user-a' : 'user-b';

/** A page of the signed-in app: only with a session, and a new one for each person. */
function SignedIn({ page: Page }: { page: ComponentType }) {
  const user = useAuthStore((s) => (s.status === 'authenticated' ? s.user : null));
  return user ? <Page key={user.id} /> : null;
}

function renderApp(ui: React.ReactElement) {
  return render(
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
}

/** A request that the server answers when the test says so. */
function lateAnswer() {
  let answer: (reply: GatewayReply) => void = () => undefined;
  const reply = new Promise<GatewayReply>((resolve) => {
    answer = resolve;
  });
  return {
    route: () => reply,
    arrives: (late: GatewayReply) =>
      act(async () => {
        answer(late);
        await new Promise((done) => setTimeout(done, 20));
      }),
  };
}

let gateway: ReturnType<typeof installFakeGateway>;

function serve(routes: Record<string, GatewayRoute>) {
  gateway = installFakeGateway({ 'POST /auth/logout': () => ({ status: 204 }), ...routes });
}

const sent = (call: string) => gateway.seen.filter((request) => request.call === call);

async function changeAccount() {
  await act(async () => void (await signOut()));
  await act(async () => adoptSession(sessionOf('user-b')));
}

const refused: GatewayReply = { status: 500, data: gatewayErrorBody('INTERNAL_ERROR') };

/**
 * A request can take up to 30 seconds. On a phone that two people use, the first can have signed out
 * and the second signed in by then. With the app's own sign-out, sign-in, cache and api client.
 */
describe('an answer to the first person, when the second is signed in', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockKeystore.clear();
    __resetSecureStoreCoordinatorForTests();
    await adoptSession(sessionOf('user-a'));
  });

  afterEach(async () => {
    gateway.uninstall();
    await act(async () => useAuthStore.getState().clearSession());
  });

  it('neither fills their vehicle form nor is saved for them', async () => {
    const save = lateAnswer();
    const plates = { 'user-a': '35TSA111', 'user-b': '35TSB111' };
    serve({
      'GET /users/me/vehicle': (request) => ({
        status: 200,
        data: { vehicleType: 'SEDAN', plate: plates[senderOf(request)] },
      }),
      'PUT /users/me/vehicle': (request) =>
        senderOf(request) === 'user-a' ? save.route() : { status: 200, data: request.body },
    });
    renderApp(<SignedIn page={VehicleScreen} />);
    fireEvent.changeText(await screen.findByDisplayValue('35TSA111'), '35TSA222');
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(sent('PUT /users/me/vehicle')).toHaveLength(1));

    await changeAccount();
    await screen.findByDisplayValue('35TSB111');
    await save.arrives({ status: 200, data: { vehicleType: 'SEDAN', plate: '35TSA222' } });

    expect(screen.getByDisplayValue('35TSB111')).toBeOnTheScreen();
    expect(mockToast).not.toHaveBeenCalled();
    // The request carries the whole vehicle.
    fireEvent.press(screen.getByText('SUV'));
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(sent('PUT /users/me/vehicle')).toHaveLength(2));
    expect(sent('PUT /users/me/vehicle')[1].body).toEqual({ vehicleType: 'SUV', plate: '35TSB111' });
  });

  it.each<[string, GatewayReply]>([
    [
      'a saved setting',
      {
        status: 200,
        data: { notificationsEnabled: false, preferredRadiusMeters: 600, preferredLocale: 'tr' },
      },
    ],
    ['a failure', refused],
  ])('says nothing and changes nothing: %s', async (_case, late) => {
    const save = lateAnswer();
    serve({
      'GET /users/me/preferences': () => ({
        status: 200,
        data: { notificationsEnabled: true, preferredRadiusMeters: 1000, preferredLocale: 'tr' },
      }),
      'PATCH /users/me/preferences': save.route,
    });
    renderApp(<SignedIn page={PreferencesScreen} />);
    fireEvent.press(await screen.findByRole('switch', { name: 'Anlık bildirimler' }));
    await waitFor(() => expect(sent('PATCH /users/me/preferences')).toHaveLength(1));

    await changeAccount();
    await screen.findByRole('switch', { name: 'Anlık bildirimler' });
    await save.arrives(late);

    expect(screen.getByRole('switch', { name: 'Anlık bildirimler' })).toBeChecked();
    expect(mockToast).not.toHaveBeenCalled();
  });

  describe('Smart Return', () => {
    type Mutations = ReturnType<typeof useSmartReturnMutations>;
    let mutations: Mutations;
    let client: QueryClient;

    function HomePage() {
      const queryClient = useQueryClient();
      const current = useSmartReturnMutations();
      useEffect(() => {
        client = queryClient;
        mutations = current;
      });
      return null;
    }

    const settingsOf = (person: Person): SmartReturnSettings => ({
      enabled: true,
      homeLatitude: person === 'user-a' ? 38.4237 : 38.46,
      homeLongitude: person === 'user-a' ? 27.1428 : 27.22,
      homeLabel: person === 'user-a' ? 'Ev A' : 'Ev B',
      defaultReturnTime: '18:30:00',
      reminderLeadMinutes: 15,
      lastPromptDate: null,
      todayStatus: 'UNKNOWN',
      todayExpectedReturnAt: null,
      todayReturnCheckCompletedAt: null,
      todayNotificationSentAt: null,
    });

    it.each<[string, string, (current: Mutations) => Promise<unknown>]>([
      [
        'the settings',
        'PUT /users/me/smart-return/settings',
        (current) => current.updateSettings.mutateAsync({ enabled: true }),
      ],
      [
        'the plan of today',
        'POST /users/me/smart-return/today/left-by-car',
        (current) => current.leftByCar.mutateAsync('2026-12-24T15:30:00Z'),
      ],
      [
        '"not by car"',
        'POST /users/me/smart-return/today/not-by-car',
        (current) => current.notByCar.mutateAsync(),
      ],
      [
        'another time',
        'PUT /users/me/smart-return/today/return-time',
        (current) => current.updateTime.mutateAsync('2026-12-24T16:30:00Z'),
      ],
      [
        'the end of the plan',
        'POST /users/me/smart-return/today/cancel',
        (current) => current.cancelToday.mutateAsync(),
      ],
    ])('gives them neither the home nor what follows the answer: %s', async (_case, call, send) => {
      const save = lateAnswer();
      serve({ [call]: save.route });
      renderApp(<SignedIn page={HomePage} />);
      // The map marks the question of the morning as asked once the answer is saved.
      const follows = jest.fn();
      act(() => void send(mutations).then(follows, () => undefined));
      await waitFor(() => expect(sent(call)).toHaveLength(1));

      await changeAccount();
      await save.arrives({ status: 200, data: settingsOf('user-a') });

      expect(client.getQueryData(meKeys.smartReturn())).toBeUndefined();
      expect(follows).not.toHaveBeenCalled();
    });

    it.each<[string, GatewayReply]>([
      ['it was saved', { status: 200, data: settingsOf('user-a') }],
      ['a failure', refused],
    ])('says nothing about the home that the first person chose on the map: %s', async (_case, late) => {
      const save = lateAnswer();
      serve({
        'GET /users/me/smart-return': (request) => ({ status: 200, data: settingsOf(senderOf(request)) }),
        'GET /users/me/preferences': () => ({
          status: 200,
          data: { notificationsEnabled: true, preferredRadiusMeters: 1000, preferredLocale: 'tr' },
        }),
        'PUT /users/me/smart-return/settings': save.route,
      });
      renderApp(<SignedIn page={SmartReturnScreen} />);
      fireEvent.press(await screen.findByText('Haritadan seç'));
      // The page under the picker has a button of this name too.
      const saveButtons = screen.getAllByRole('button', { name: 'Kaydet' });
      fireEvent.press(saveButtons[saveButtons.length - 1]);
      await waitFor(() => expect(sent('PUT /users/me/smart-return/settings')).toHaveLength(1));

      await changeAccount();
      await screen.findByText('Ev B');
      await save.arrives(late);

      expect(screen.getByText('Ev B')).toBeOnTheScreen();
      expect(mockToast).not.toHaveBeenCalled();
    });
  });

  const spot = {
    id: '0b8f6c3a-0000-4000-8000-000000000001',
    status: 'ACTIVE',
    endReason: null,
  } as unknown as PublicSpot;

  it.each<[string, GatewayReply]>([
    ['it was withdrawn', { status: 200, data: { ...spot, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' } }],
    ['a failure', refused],
  ])('says nothing about the spot that the first person took back: %s', async (_case, late) => {
    const withdrawal = lateAnswer();
    const call = `POST /parking/spots/${spot.id}/withdraw`;
    serve({ [call]: withdrawal.route });
    const OwnSpot = () => <WithdrawSpotButton spot={spot} />;
    renderApp(<SignedIn page={OwnSpot} />);
    fireEvent.press(screen.getByRole('button', { name: 'Paylaşımı geri çek' }));
    fireEvent.press(screen.getByRole('button', { name: 'Geri çek' }));
    await waitFor(() => expect(sent(call)).toHaveLength(1));

    await changeAccount();
    await withdrawal.arrives(late);

    expect(mockToast).not.toHaveBeenCalled();
  });

  it.each<[string, GatewayReply]>([
    ['it was taken', { status: 200, data: { ...spot, status: 'FILLED' } }],
    ['it was given back before', { status: 409, data: gatewayErrorBody('SPOT_ALREADY_GIVEN_BACK') }],
    ['a failure', refused],
  ])('says nothing about the spot that the first person claimed, and still offers it: %s', async (_case, late) => {
    const claim = lateAnswer();
    const call = `POST /parking/spots/${spot.id}/claim`;
    serve({ [call]: claim.route });
    const OtherSpot = () => <SpotActions spotId={spot.id} variant="bar" viewerOwnsSpot={false} />;
    renderApp(<SignedIn page={OtherSpot} />);
    const claimButtons = () => screen.queryAllByRole('button', { name: 'Buraya park ettim' });
    fireEvent.press(claimButtons()[0]);
    // The question has the same words on its button.
    fireEvent.press(claimButtons().at(-1)!);
    await waitFor(() => expect(sent(call)).toHaveLength(1));

    await changeAccount();
    await claim.arrives(late);

    expect(mockToast).not.toHaveBeenCalled();
    expect(claimButtons()).toHaveLength(1);
  });

  it('does not tell them that their car could not be saved', async () => {
    const start = lateAnswer();
    serve({ 'POST /parking/sessions': start.route });
    const candidate = {
      id: 'candidate-1',
      channel: 'MUNICIPAL_FACILITY',
      refId: 'facility-1',
      title: 'Konak Otopark',
      latitude: 38.42,
      longitude: 27.13,
      distanceMeters: 220,
      baselineOrder: 0,
      reasons: [],
    } as unknown as ParkingCandidate;
    const Recommendation = () => (
      <RecommendationCard
        candidate={candidate}
        rankIndex={0}
        selected={false}
        onSelect={() => undefined}
        parkHereEnabled
      />
    );
    renderApp(<SignedIn page={Recommendation} />);
    fireEvent.press(screen.getByText('Buraya park ettim'));
    await waitFor(() => expect(sent('POST /parking/sessions')).toHaveLength(1));

    await changeAccount();
    await start.arrives(refused);

    expect(mockToast).not.toHaveBeenCalled();
  });
});

describe('a sign-in whose page was left before the answer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockKeystore.clear();
    __resetSecureStoreCoordinatorForTests();
    act(() => useAuthStore.getState().clearSession());
  });

  afterEach(async () => {
    gateway.uninstall();
    await act(async () => useAuthStore.getState().clearSession());
  });

  it.each<[string, Person | null]>([
    ['the next person is still typing', null],
    ['the next person is signed in', 'user-b'],
  ])('signs nobody in, and ends the session on the server: %s', async (_case, next) => {
    const login = lateAnswer();
    serve({ 'POST /auth/login': login.route });
    const page = renderApp(<LoginScreen />);
    fireEvent.changeText(screen.getByLabelText('E-posta'), 'user-a@example.test');
    fireEvent.changeText(screen.getByLabelText('Şifre'), 'test-password-value');
    fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    await waitFor(() => expect(sent('POST /auth/login')).toHaveLength(1));

    page.unmount();
    if (next) await act(async () => adoptSession(sessionOf(next)));
    await login.arrives({ status: 200, data: sessionOf('user-a') });

    expect(useAuthStore.getState().user?.id ?? null).toBe(next);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(sent('POST /auth/logout').map((request) => request.body)).toEqual([
      { refreshToken: 'refresh-user-a' },
    ]);
  });
});
