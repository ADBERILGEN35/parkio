import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayRequest,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

const user = {
  id: 'user-a',
  email: 'a@parkio.dev',
  roles: ['USER'],
  status: 'ACTIVE',
  emailVerified: true,
} as never;

const profileRoutes: Record<string, GatewayRoute> = {
  'GET /users/me': () => ({
    status: 200,
    data: { id: 'user-a', displayName: 'Ayşe', email: 'a@parkio.dev', createdAt: '2026-01-01T09:00:00Z' },
  }),
  'GET /users/me/stats': () => ({
    status: 200,
    data: { trustScore: 90, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 },
  }),
};

/**
 * #665: the profile's "Tüm cihazlardan çıkış" runs through the real sign-out and api client (only
 * the HTTP adapter is fake). When the server cannot revoke the other sessions, the user is told so
 * in Turkish, and this device is signed out all the same.
 */
describe('profile sign-out of all devices', () => {
  let uninstall: () => void = () => undefined;

  function gateway(logoutAll: GatewayRoute): GatewayRequest[] {
    const installed = installFakeGateway({
      ...profileRoutes,
      'POST /auth/logout-all': logoutAll,
      'POST /auth/logout': () => ({ status: 204 }),
    });
    uninstall = installed.uninstall;
    return installed.seen;
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await tokenStorage.persistSession({
      accessToken: 'access-live',
      refreshToken: 'refresh-live',
      userId: 'user-a',
    });
    useAuthStore.getState().setSession(user);
  });

  afterEach(() => {
    uninstall();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  async function confirmSignOutAll() {
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );
    fireEvent.press(await screen.findByRole('button', { name: tr['profile.signOutAll'] }));
    // The dialog's confirm button repeats the row's label.
    const [, confirm] = screen.getAllByRole('button', { name: tr['profile.signOutAll'] });
    fireEvent.press(confirm);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)/welcome'));
  }

  it('has the failure message in Turkish (siz) and English', () => {
    expect(tr['profile.signOutAllFailed']).toBe(
      'Diğer cihazlardaki oturumlar kapatılamadı, ancak bu cihazdan çıkış yapıldı. Tekrar giriş yapıp yeniden deneyin.',
    );
    expect(en['profile.signOutAllFailed']).toBe(
      'Could not sign out your other devices, but this device was signed out. Sign in and try again.',
    );
  });

  it('says so in Turkish when logout-all fails, and still signs this device out', async () => {
    const seen = gateway(() => ({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') }));

    await confirmSignOutAll();

    // The toast is raised before the redirect, which confirmSignOutAll waited for.
    expect(screen.getByText(tr['profile.signOutAllFailed'])).toBeOnTheScreen();
    expect(seen.filter(({ call }) => call.startsWith('POST')).map(({ call }) => call)).toEqual([
      'POST /auth/logout-all',
      'POST /auth/logout',
    ]);
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
  });

  it('revokes every session with the access token and shows no failure', async () => {
    const seen = gateway(({ authorization }) =>
      authorization === 'Bearer access-live'
        ? { status: 204 }
        : { status: 401, data: gatewayErrorBody('MISSING_TOKEN') },
    );

    await confirmSignOutAll();

    expect(seen.filter(({ call }) => call.startsWith('POST'))).toEqual([
      { call: 'POST /auth/logout-all', authorization: 'Bearer access-live', body: undefined },
    ]);
    expect(screen.queryByText(tr['profile.signOutAllFailed'])).toBeNull();
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
  });
});
