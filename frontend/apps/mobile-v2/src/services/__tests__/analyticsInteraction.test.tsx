/**
 * Active time per screen counts only up to a minute after the last interaction. The root layout
 * reports every touch, so a screen used for longer (panning the map, scrolling a list) is not cut
 * off at 60 seconds.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import RootLayout from '../../../app/_layout';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockNoteInteraction = jest.fn();
let mockFonts: [boolean, Error | null] = [true, null];

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  function Stack() {
    return <Text>map screen</Text>;
  }
  Stack.Screen = function Screen() {
    return null;
  };
  const router = { push: jest.fn() };
  return { Stack, useRouter: () => router, usePathname: () => '/map', useSegments: () => [] };
});
jest.mock('react-native-gesture-handler', () => ({}));
jest.mock('@expo-google-fonts/inter', () => ({
  useFonts: () => mockFonts,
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
const mockSendUnsentLocale = jest.fn(async () => undefined);
jest.mock('@/services/accountLocale', () => ({ sendUnsentLocale: () => mockSendUnsentLocale() }));
jest.mock('@/services/auth', () => ({ bootstrapSession: async () => undefined }));
jest.mock('@/features/auth/useSessionRestoreRetry', () => ({ useSessionRestoreRetry: () => undefined }));
jest.mock('@/features/notifications/unreadNotifications', () => ({ useAppIconUnreadBadge: () => undefined }));
jest.mock('@/components/feedback/FloatingOfflinePill', () => ({ FloatingOfflinePill: () => null }));
jest.mock('@/services/pushNotifications', () => ({
  addNotificationTapListener: () => () => undefined,
  configureForegroundHandling: () => undefined,
  guardNotificationRoute: (route: string) => route,
  loadHandledNotificationTaps: async () => undefined,
  registerForPushNotifications: async () => null,
  resumePushTokenRelease: async () => undefined,
}));
jest.mock('@/services/productAnalytics', () => ({
  initProductAnalytics: async () => undefined,
  setAnalyticsFocused: () => undefined,
  setAnalyticsForeground: () => undefined,
  trackScreenViewed: () => undefined,
  noteAnalyticsInteraction: () => mockNoteInteraction(),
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

// MC-11: the fonts are copied into the cache folder at start, which a full phone refuses.
it('opens with the system font when the fonts cannot be loaded', async () => {
  useAuthStore.setState({ status: 'anonymous', user: null });
  useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
  mockFonts = [false, null];
  const view = render(<RootLayout />);
  expect(screen.queryByText('map screen')).toBeNull();
  mockFonts = [false, new Error('ENOSPC')];
  view.rerender(<RootLayout />);
  expect(await screen.findByText('map screen')).toBeTruthy();
  mockFonts = [true, null];
});

// MC-09: also a choice made before the sign-in, or one that failed.
it('sends an unsent language choice once somebody is signed in, not before', async () => {
  useAuthStore.setState({ status: 'anonymous', user: null });
  useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
  render(<RootLayout />);
  await screen.findByText('map screen');
  expect(mockSendUnsentLocale).not.toHaveBeenCalled();
  act(() => useAuthStore.setState({ status: 'authenticated', user: { id: 'user-a', roles: ['USER'] } as never }));
  expect(mockSendUnsentLocale).toHaveBeenCalledTimes(1);
});

describe('touches reported to product analytics', () => {
  beforeEach(() => {
    mockNoteInteraction.mockClear();
    useAuthStore.setState({ status: 'anonymous', user: null });
    useOnboardingStore.setState({ hydrated: true, hydrate: async () => undefined } as never);
  });

  it('reports a touch anywhere in a screen as an interaction', async () => {
    render(<RootLayout />);
    const content = await screen.findByText('map screen');

    fireEvent(content, 'touchStart', { nativeEvent: { touches: [] } });
    fireEvent(content, 'touchStart', { nativeEvent: { touches: [] } });

    expect(mockNoteInteraction).toHaveBeenCalledTimes(2);
  });
});
