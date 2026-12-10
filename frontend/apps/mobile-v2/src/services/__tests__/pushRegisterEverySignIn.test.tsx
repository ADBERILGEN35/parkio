/**
 * C23 item 5: the app registers its push token after every sign-in, not only at start. A session
 * the server ended (sign-out everywhere, a password change or reset, an admin) loses its push
 * tokens there, so a device that signs in again must register at once to get its pushes back.
 * The service forgets the registration of an ended session (pushRegistrationSession.test.ts); this
 * pins the root layout asking for a registration each time a session begins, in the same run.
 */

import { act, render, screen, waitFor } from '@testing-library/react-native';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import RootLayout from '../../../app/_layout';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockRegisterForPushNotifications = jest.fn();
const mockResumePushTokenRelease = jest.fn();

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  function Stack() {
    return <Text>current screen</Text>;
  }
  Stack.Screen = function Screen() {
    return null;
  };
  const router = { push: jest.fn() };
  return { Stack, useRouter: () => router, usePathname: () => '/map', useSegments: () => [] };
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
jest.mock('@/services/api', () => ({}));
jest.mock('@/services/auth', () => ({ bootstrapSession: async () => undefined }));
jest.mock('@/features/auth/useSessionRestoreRetry', () => ({ useSessionRestoreRetry: () => undefined }));
jest.mock('@/features/notifications/unreadNotifications', () => ({ useAppIconUnreadBadge: () => undefined }));
jest.mock('@/components/feedback/FloatingOfflinePill', () => ({ FloatingOfflinePill: () => null }));
jest.mock('@/services/pushNotifications', () => ({
  addNotificationTapListener: () => () => undefined,
  configureForegroundHandling: () => undefined,
  dismissDeliveredNotifications: async () => undefined,
  guardNotificationRoute: (route: string) => route,
  loadHandledNotificationTaps: async () => undefined,
  registerForPushNotifications: (...args: unknown[]) => mockRegisterForPushNotifications(...args),
  resumePushTokenRelease: (...args: unknown[]) => mockResumePushTokenRelease(...args),
}));
jest.mock('@/services/productAnalytics', () => ({
  initProductAnalytics: async () => undefined,
  noteAnalyticsInteraction: () => undefined,
  resetProductAnalyticsIdentity: async () => undefined,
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

function user(id: string) {
  return { id, email: `${id}@parkio.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true } as never;
}

/** A sign-in on the sign-in or registration screen (adoptSession). */
function signIn(id: string) {
  act(() => useAuthStore.getState().setSession(user(id)));
}

/** The server ended the session: an expired or revoked refresh token goes through clearSession(). */
function sessionEnded() {
  act(() => useAuthStore.getState().clearSession('expired'));
}

async function renderApp() {
  render(<RootLayout />);
  await screen.findByText('current screen');
}

describe('push registration after every sign-in (C23 item 5)', () => {
  beforeEach(() => {
    mockRegisterForPushNotifications.mockReset();
    mockRegisterForPushNotifications.mockResolvedValue(null);
    mockResumePushTokenRelease.mockReset();
    mockResumePushTokenRelease.mockResolvedValue(undefined);
    useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
  });

  it('registers once a session begins, and again when the device signs in after its session ended', async () => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    await renderApp();
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();

    signIn('account-a');
    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(1));

    sessionEnded();
    signIn('account-a');

    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(2));
    expect(mockRegisterForPushNotifications.mock.calls).toEqual([[], []]);
  });

  it('registers for the next account after a sign-out in the same run', async () => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    await renderApp();
    signIn('account-a');
    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(1));

    act(() => useAuthStore.getState().clearSession());
    signIn('account-b');

    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(2));
  });

  it('registers when a restore that waited for the connection succeeds', async () => {
    useAuthStore.setState({ status: 'restorePending', user: null });
    await renderApp();
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();

    act(() => useAuthStore.getState().setRefreshedSession(user('account-a')));

    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(1));
  });
});

// MAUTH-12: a sign-out that could not give the push token up yet (offline) is finished later.
describe('push token release that an earlier run could not finish', () => {
  beforeEach(() => {
    mockRegisterForPushNotifications.mockResolvedValue(null);
    mockResumePushTokenRelease.mockReset();
    mockResumePushTokenRelease.mockResolvedValue(undefined);
    useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
  });

  it('is taken up at start', async () => {
    useAuthStore.setState({ status: 'anonymous', user: null });

    await renderApp();

    expect(mockResumePushTokenRelease).toHaveBeenCalledTimes(1);
  });
});
