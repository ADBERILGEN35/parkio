/**
 * An installed app stays on phones for years and no server change can add this to it later: the app
 * says which version it is, and one agreed answer leads to a page that asks for the update.
 * Through the real root layout and api client; only the HTTP adapter and the navigator are fake.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import { tr } from '@/i18n/translations';
import { apiClient, appealApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useClientUpdateStore } from '@/state/clientUpdateStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { gatewayErrorBody, installFakeGateway } from '@/test/fakeGateway';
import RootLayout from '../../../../app/_layout';

const mockPush = jest.fn();

jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1.4.2',
  nativeBuildVersion: '17',
  applicationId: 'dev.parkio.mobilev2',
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  function Stack() {
    return <Text>map screen</Text>;
  }
  Stack.Screen = function Screen() {
    return null;
  };
  const router = { push: (href: string) => mockPush(href) };
  return { Stack, useRouter: () => router, usePathname: () => '/map', useSegments: () => [] };
});
jest.mock('react-native-gesture-handler', () => ({}));
jest.mock('@expo-google-fonts/inter', () => ({
  useFonts: () => [true, null],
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
jest.mock('@/services/accountLocale', () => ({ sendUnsentLocale: async () => undefined }));
jest.mock('@/services/auth', () => ({ bootstrapSession: async () => undefined }));
jest.mock('@/features/auth/useSessionRestoreRetry', () => ({ useSessionRestoreRetry: () => undefined }));
jest.mock('@/features/notifications/unreadNotifications', () => ({ useAppIconUnreadBadge: () => undefined }));
jest.mock('@/components/feedback/FloatingOfflinePill', () => ({ FloatingOfflinePill: () => null }));
let mockTapListener: ((route: string) => void) | null = null;
jest.mock('@/services/pushNotifications', () => ({
  addNotificationTapListener: (listener: (route: string) => void) => {
    mockTapListener = listener;
    return () => {
      mockTapListener = null;
    };
  },
  configureForegroundHandling: () => undefined,
  guardNotificationRoute: (route: string) => route,
  loadHandledNotificationTaps: async () => undefined,
  registerForPushNotifications: async () => null,
  resumePushTokenRelease: async () => undefined,
}));
jest.mock('@/services/productAnalytics', () => ({
  ...jest.requireActual('@/services/productAnalytics'),
  initProductAnalytics: async () => undefined,
  setAnalyticsFocused: () => undefined,
  setAnalyticsForeground: () => undefined,
  trackScreenViewed: () => undefined,
}));
jest.mock('@/providers/AppProviders', () => {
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
          <LocaleProvider>{children}</LocaleProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    ),
  };
});

describe('an app that the server calls too old', () => {
  let uninstall: () => void = () => undefined;
  let answer: { status: number; data: unknown };

  beforeEach(async () => {
    jest.clearAllMocks();
    answer = { status: 426, data: gatewayErrorBody('CLIENT_UPDATE_REQUIRED') };
    uninstall = installFakeGateway({
      'GET /ping': () => answer,
      'GET /moderation/cases/me': () => answer,
    }).uninstall;
    useAuthStore.setState({ status: 'authenticated', user: { id: 'user-a', roles: ['USER'] } as never });
    useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
    useClientUpdateStore.setState({ required: false });
    render(<RootLayout />);
    await screen.findByText('map screen');
  });

  afterEach(() => {
    uninstall();
    jest.restoreAllMocks();
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  const request = () => act(async () => void (await apiClient.get('/ping').catch(() => undefined)));

  it('says its version and build with every request, next to the header the sign-in needs', async () => {
    const seen: (string | undefined)[] = [];
    apiClient.defaults.adapter = async (config) => {
      seen.push(config.headers.get('X-Parkio-Client') as string);
      seen.push(config.headers.get('X-Parkio-Client-Version') as string);
      return { status: 200, statusText: 'OK', data: '', headers: {}, config };
    };
    await apiClient.get('/ping');

    expect(seen).toEqual(['mobile', `${Platform.OS}/1.4.2+17`]);
  });

  it('shows the page in place of every screen, and keeps the session', async () => {
    await request();

    expect(screen.getByRole('header', { name: tr['update.required.title'] })).toBeOnTheScreen();
    expect(screen.getByText(tr['update.required.body'])).toBeOnTheScreen();
    expect(screen.queryByText('map screen')).toBeNull();
    expect(useAuthStore.getState().status).toBe('authenticated');
  });

  it('shows it for a request outside the session too', async () => {
    await act(async () => void (await appealApi.getCasesAboutMe('appeal-token').catch(() => undefined)));

    expect(screen.getByRole('header', { name: tr['update.required.title'] })).toBeOnTheScreen();
  });

  it.each([
    [400, 'CLIENT_UPDATE_REQUIRED', gatewayErrorBody('CLIENT_UPDATE_REQUIRED')],
    [404, 'NOT_FOUND', gatewayErrorBody('NOT_FOUND')],
    [409, 'CONFLICT', gatewayErrorBody('CONFLICT')],
    // A proxy on the way can answer 426 about the protocol.
    [426, 'UPGRADE_REQUIRED', gatewayErrorBody('UPGRADE_REQUIRED')],
    [426, "without the server's error body", 'Upgrade Required'],
    [429, 'RATE_LIMITED', gatewayErrorBody('RATE_LIMITED')],
  ])('stays on the screen for %i %s', async (status, _name, data) => {
    answer = { status, data };
    await request();

    expect(screen.getByText('map screen')).toBeOnTheScreen();
  });

  // The server's rule can be a mistake that is taken back: nobody has to find out how to restart.
  it('goes on when the server accepts the app again', async () => {
    await request();
    answer = { status: 200, data: {} };
    fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));

    expect(await screen.findByText('map screen')).toBeOnTheScreen();
  });

  // expo-router throws on a navigation while its navigator is not mounted.
  it('does not open a notification behind the page', async () => {
    await waitFor(() => expect(mockTapListener).not.toBeNull());
    await request();
    act(() => mockTapListener?.('/(main)/reports'));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('opens the store page on Android, the web address where there is no store app', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const open = jest
      .spyOn(Linking, 'openURL')
      .mockRejectedValueOnce(new Error('No Activity found'))
      .mockResolvedValueOnce(true);
    await request();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['update.required.openStore'] }));
    });

    expect(open.mock.calls.map(([url]) => url)).toEqual([
      'market://details?id=dev.parkio.mobilev2',
      'https://play.google.com/store/apps/details?id=dev.parkio.mobilev2',
    ]);
  });
});
