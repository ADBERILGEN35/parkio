/**
 * #686: the app is started from a push, restores its session, and later refreshes its access token,
 * through the real root layout, auth bootstrap, api client and refresh handler. Only the HTTP
 * adapter (a fake gateway), expo-notifications and the navigator are fake.
 */

import { act, render, waitFor } from '@testing-library/react-native';
import { QueryClient } from '@tanstack/react-query';
import { refreshSession } from '@parkio/api-client';
import type { AppNotification } from '@parkio/types';
import { createMobileQueryClient } from '@/providers/query-client';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { writeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';
import { retrySessionRestore } from '@/services/auth';
import { gatewayErrorBody, installFakeGateway } from '@/test/fakeGateway';
import RootLayout from '../../../../app/_layout';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
type Response = ReturnType<typeof tapOn>;
let mockLastResponse: Response | null = null;
const mockListeners = new Set<(response: Response) => void>();
const mockSetBadgeCountAsync = jest.fn(async (_count: number) => true);
/** Each navigation, with whether the navigator was mounted when it was asked for. */
const mockPush = jest.fn();
let mockNavigatorMounted = false;
let mockQueryClient: QueryClient;

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
  requestPermissionsAsync: async () => ({ granted: false }),
  getLastNotificationResponse: () => mockLastResponse,
  getLastNotificationResponseAsync: async () => mockLastResponse,
  clearLastNotificationResponse: () => {
    mockLastResponse = null;
  },
  clearLastNotificationResponseAsync: async () => {
    mockLastResponse = null;
  },
  addNotificationResponseReceivedListener: (listener: (response: Response) => void) => {
    mockListeners.add(listener);
    return { remove: () => mockListeners.delete(listener) };
  },
  addNotificationReceivedListener: () => ({ remove: () => undefined }),
  setBadgeCountAsync: (count: number) => mockSetBadgeCountAsync(count),
}));

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  // expo-router throws on a navigation asked for before the root navigator is mounted.
  function Stack() {
    React.useEffect(() => {
      mockNavigatorMounted = true;
      return () => {
        mockNavigatorMounted = false;
      };
    }, []);
    return null;
  }
  Stack.Screen = function Screen() {
    return null;
  };
  const router = { push: (href: string) => mockPush(mockNavigatorMounted, href) };
  return { Stack, useRouter: () => router, usePathname: () => '/', useSegments: () => [] };
});

jest.mock('react-native-gesture-handler', () => ({}));
jest.mock('@expo-google-fonts/inter', () => ({
  useFonts: () => [true],
  Inter_400Regular: 1,
  Inter_500Medium: 1,
  Inter_600SemiBold: 1,
  Inter_700Bold: 1,
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: async () => true,
  hideAsync: async () => true,
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('@/components/feedback/OfflineBanner', () => ({ OfflineBanner: () => null }));
jest.mock('@/services/productAnalytics', () => ({
  ...jest.requireActual('@/services/productAnalytics'),
  initProductAnalytics: async () => undefined,
  setAnalyticsFocused: () => undefined,
  setAnalyticsForeground: () => undefined,
  trackScreenViewed: () => undefined,
}));
// The app's providers without the gesture and bottom-sheet hosts, which the root layout does not use.
jest.mock('@/providers/AppProviders', () => {
  const { QueryClientProvider } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const { SafeAreaProvider } =
    jest.requireActual<typeof import('react-native-safe-area-context')>('react-native-safe-area-context');
  const { LocaleProvider } = jest.requireActual<typeof import('@/i18n/LocaleProvider')>('@/i18n/LocaleProvider');
  const { ThemeProvider } = jest.requireActual<typeof import('@/theme/ThemeProvider')>('@/theme/ThemeProvider');
  return {
    AppProviders: ({ children }: { children: React.ReactNode }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 47, left: 0, right: 0, bottom: 34 },
        }}
      >
        <ThemeProvider>
          <LocaleProvider>
            <QueryClientProvider client={mockQueryClient}>{children}</QueryClientProvider>
          </LocaleProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    ),
  };
});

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
};

function notification(id: string, status: AppNotification['status']): AppNotification {
  return {
    id,
    type: 'SYSTEM',
    channel: 'PUSH',
    title: 'Parkio',
    body: 'Parkio',
    metadata: {},
    status,
    createdAt: '2026-11-30T09:00:00Z',
    readAt: status === 'READ' ? '2026-11-30T09:30:00Z' : null,
  };
}

/** A tap on a push whose payload targets `route`, as expo-notifications reports it. */
function tapOn(identifier: string, route: string) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      date: 1_764_496_800_000,
      request: { identifier, content: { data: { route } }, trigger: null },
    },
  };
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('a push that started the app (#686)', () => {
  let uninstall: () => void = () => undefined;
  let refreshes: number;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockListeners.clear();
    mockNavigatorMounted = false;
    mockQueryClient = createMobileQueryClient();
    refreshes = 0;
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'bootstrapping', user: null, sessionEpoch: 0 });
    // The session the app restores at start.
    await tokenStorage.persistSession({
      accessToken: 'access-0',
      refreshToken: 'refresh-0',
      userId: 'user-a',
    });
    uninstall = installFakeGateway({
      // A new user object on every refresh, as the server sends.
      'POST /auth/refresh-token': () => {
        refreshes += 1;
        return {
          status: 200,
          data: { accessToken: `access-${refreshes}`, refreshToken: `refresh-${refreshes}`, user: { ...user } },
        };
      },
      'GET /notifications/me': () => ({
        status: 200,
        data: [notification('n-1', 'SENT'), notification('n-2', 'SENT'), notification('n-3', 'READ')],
      }),
    }).uninstall;
    mockLastResponse = tapOn('launch', '/(main)/reports');
  });

  afterEach(() => {
    uninstall();
    mockQueryClient.clear();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('opens its route once, after the session restore, and not again after a token refresh', async () => {
    const view = render(<RootLayout />);

    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    await settle();
    // Asked for once the navigator was there, not before it.
    expect(mockPush.mock.calls).toEqual([[true, '/(main)/reports']]);

    // An access token refresh, as after ~15 minutes of use: the store gets a new user object.
    const userBefore = useAuthStore.getState().user;
    await act(async () => {
      await refreshSession();
    });
    await settle();

    expect(refreshes).toBe(2);
    expect(useAuthStore.getState().user).not.toBe(userBefore);
    expect(mockPush.mock.calls).toEqual([[true, '/(main)/reports']]);
    expect(mockListeners.size).toBe(1);

    // A later tap still opens its own route.
    act(() => {
      const tap = tapOn('tap-1', '/(main)/my-spots');
      mockLastResponse = tap;
      for (const listener of [...mockListeners]) listener(tap);
    });
    expect(mockPush.mock.calls).toEqual([
      [true, '/(main)/reports'],
      [true, '/(main)/(tabs)/my-spots'],
    ]);

    view.unmount();
  });

  it('shows the unread count on the app icon, and clears it on sign-out', async () => {
    const view = render(<RootLayout />);

    await waitFor(() => expect(mockSetBadgeCountAsync).toHaveBeenLastCalledWith(2));

    act(() => useAuthStore.getState().clearSession());

    await waitFor(() => expect(mockSetBadgeCountAsync).toHaveBeenLastCalledWith(0));
    view.unmount();
  });
});

/**
 * #686: a tap belongs to the session it was made in. One made while signed out never opens for
 * whoever signs in next, and one routed before a restart does not open again.
 */
describe('a push tapped outside a session, or before a restart (#686)', () => {
  let uninstall: () => void = () => undefined;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockListeners.clear();
    mockNavigatorMounted = false;
    mockQueryClient = createMobileQueryClient();
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'bootstrapping', user: null, sessionEpoch: 0 });
    uninstall = installFakeGateway({
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-1', refreshToken: 'refresh-1', user: { ...user } },
      }),
      'GET /notifications/me': () => ({ status: 200, data: [] }),
    }).uninstall;
    mockLastResponse = null;
  });

  afterEach(() => {
    uninstall();
    mockQueryClient.clear();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('drops a tap made while signed out, so it does not open after the next sign-in', async () => {
    // No stored session: the app starts signed out, from a push.
    mockLastResponse = tapOn('signed-out-launch', '/(main)/reports');
    const view = render(<RootLayout />);
    await waitFor(() => expect(useAuthStore.getState().status).toBe('anonymous'));
    await settle();

    // A tap while signed out: delivered to any listener, and kept as the platform's last response.
    act(() => {
      const tap = tapOn('signed-out-tap', '/(main)/impact');
      mockLastResponse = tap;
      for (const listener of [...mockListeners]) listener(tap);
    });
    act(() => useAuthStore.getState().setSession({ ...user } as never));
    await settle();

    expect(mockPush).not.toHaveBeenCalled();
    view.unmount();
  });

  it('keeps the launch tap while the session restore is pending, and opens it once the restore succeeds', async () => {
    // #697: a transient refresh failure at cold start leaves the restore pending, not signed out.
    await tokenStorage.persistSession({ accessToken: 'access-0', refreshToken: 'refresh-0', userId: 'user-a' });
    let refreshUnavailable = true;
    uninstall();
    uninstall = installFakeGateway({
      'POST /auth/refresh-token': () =>
        refreshUnavailable
          ? { status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') }
          : { status: 200, data: { accessToken: 'access-1', refreshToken: 'refresh-1', user: { ...user } } },
      'GET /notifications/me': () => ({ status: 200, data: [] }),
    }).uninstall;
    mockLastResponse = tapOn('launch-while-restoring', '/(main)/reports');

    const view = render(<RootLayout />);
    await waitFor(() => expect(useAuthStore.getState().status).toBe('restorePending'));
    await waitFor(() => expect(mockListeners.size).toBe(1));
    await settle();
    expect(mockPush).not.toHaveBeenCalled();

    refreshUnavailable = false;
    await act(async () => {
      await retrySessionRestore();
    });
    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    await settle();

    expect(mockPush.mock.calls).toEqual([[true, '/(main)/reports']]);
    view.unmount();
  });

  it('does not open a tap again that was routed before the app restarted', async () => {
    await tokenStorage.persistSession({ accessToken: 'access-0', refreshToken: 'refresh-0', userId: 'user-a' });
    const launch = tapOn('routed-before-restart', '/(main)/reports');
    // What the previous process stored when it routed this tap (`identifier@date`).
    await writeJson('push-handled-taps', [`${launch.notification.request.identifier}@${launch.notification.date}`]);
    mockLastResponse = launch;

    const view = render(<RootLayout />);
    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    await waitFor(() => expect(mockListeners.size).toBe(1));
    await settle();

    expect(mockPush).not.toHaveBeenCalled();
    view.unmount();
  });
});
