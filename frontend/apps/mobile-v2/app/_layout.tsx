import 'react-native-gesture-handler';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { Stack, usePathname, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { OfflineBanner } from '@/components/feedback/OfflineBanner';
import { AppProviders } from '@/providers/AppProviders';
// Importing the api module wires the single-flight refresh handler exactly once.
import '@/services/api';
import { bootstrapSession } from '@/services/auth';
import {
  initProductAnalytics,
  setAnalyticsFocused,
  setAnalyticsForeground,
  trackScreenViewed,
} from '@/services/productAnalytics';
import {
  addNotificationTapListener,
  configureForegroundHandling,
  guardNotificationRoute,
  registerForPushNotifications,
} from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useAppIconUnreadBadge } from '@/features/notifications/unreadNotifications';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useMunicipalFilterStore } from '@/features/municipal/municipalFilterStore';
import { useTheme } from '@/theme/ThemeProvider';

// Foreground notifications render as a banner instead of being swallowed.
configureForegroundHandling();

// Keep the native splash up until fonts + session restore settle.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    <AppProviders>
      <RootNavigator />
    </AppProviders>
  );
}

function RootNavigator() {
  const router = useRouter();
  const pathname = usePathname();
  const segments = useSegments();
  const theme = useTheme();
  const [fontsLoaded] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const authStatus = useAuthStore((s) => s.status);
  const onboardingHydrated = useOnboardingStore((s) => s.hydrated);

  useEffect(() => {
    void bootstrapSession();
    void useOnboardingStore.getState().hydrate();
    void useShareDraftStore.getState().hydrate();
    void useMunicipalFilterStore.getState().hydrate();
    void initProductAnalytics();
  }, []);

  useEffect(() => {
    const onChange = (state: AppStateStatus) => {
      const active = state === 'active';
      setAnalyticsForeground(active);
      // Root layout has no screen focus effect; treat foreground as focused.
      setAnalyticsFocused(active);
    };
    onChange(AppState.currentState);
    const sub = AppState.addEventListener('change', onChange);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const route =
      pathname && pathname.length > 0
        ? pathname
        : segments.length > 0
          ? `/${segments.join('/')}`
          : '/';
    trackScreenViewed(route);
  }, [pathname, segments]);

  const ready = fontsLoaded && authStatus !== 'bootstrapping' && onboardingHydrated;

  useEffect(() => {
    if (ready) {
      void SplashScreen.hideAsync();
    }
  }, [ready]);

  // Register the push token once a session exists (the endpoint is per-user).
  // Fails soft where remote push is unavailable (e.g. Expo Go).
  useEffect(() => {
    if (authStatus === 'authenticated') {
      void registerForPushNotifications();
    }
  }, [authStatus]);

  // Notification taps (including the cold-start one) deep-link into an
  // allow-listed route for the current role set. Each tap is routed once (#686):
  // - The listener subscribes once the Stack is mounted and a session exists. A route pushed
  //   before the navigator exists throws, so the tap that started the app waits for the restore.
  // - The roles are read when a tap arrives. A session refresh replaces `user` (about every
  //   15 minutes) and must not subscribe again.
  const canNavigate = ready && authStatus === 'authenticated';
  useEffect(() => {
    if (!canNavigate) return undefined;
    return addNotificationTapListener((route) => {
      const guarded = guardNotificationRoute(route, useAuthStore.getState().user?.roles ?? []);
      if (guarded) {
        router.push(guarded);
      }
    });
  }, [canNavigate, router]);

  // The unread count on the app icon, where the platform shows one (#686).
  useAppIconUnreadBadge(authStatus);

  if (!ready) {
    return null;
  }

  return (
    <>
      <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.background },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="(onboarding)" />
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(public)" />
        <Stack.Screen name="(main)" />
      </Stack>
      {/* Floating overlay pill — rendered after the Stack so it paints on top. */}
      <OfflineBanner />
    </>
  );
}
