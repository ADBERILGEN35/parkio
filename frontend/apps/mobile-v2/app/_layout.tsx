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
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View, type AppStateStatus } from 'react-native';
import { FloatingOfflinePill } from '@/components/feedback/FloatingOfflinePill';
import { pageColumn } from '@/components/layout/pageColumn';
import { AppProviders } from '@/providers/AppProviders';
// Importing the api module wires the single-flight refresh handler exactly once.
import '@/services/api';
import { installGlobalErrorHandlers } from '@/services/appErrors';
import { sendUnsentLocale } from '@/services/accountLocale';
import { bootstrapSession } from '@/services/auth';
import { UpdateRequiredScreen } from '@/features/app-update/UpdateRequiredScreen';
import { useSessionRestoreRetry } from '@/features/auth/useSessionRestoreRetry';
import { watchAccountLeaves } from '@/features/auth/perUserState';
import {
  initProductAnalytics,
  noteAnalyticsInteraction,
  setAnalyticsFocused,
  setAnalyticsForeground,
  trackScreenViewed,
} from '@/services/productAnalytics';
import {
  addNotificationTapListener,
  configureForegroundHandling,
  guardNotificationRoute,
  loadHandledNotificationTaps,
  registerForPushNotifications,
  resumePushTokenRelease,
} from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { useClientUpdateStore } from '@/state/clientUpdateStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useAppIconUnreadBadge } from '@/features/notifications/unreadNotifications';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useMunicipalFilterStore } from '@/features/municipal/municipalFilterStore';
import { useTheme } from '@/theme/ThemeProvider';

// Uncaught errors and unhandled rejections are recorded before the runtime's own handling.
installGlobalErrorHandlers();

// Foreground notifications render as a banner instead of being swallowed.
configureForegroundHandling();

// A session the server ends, or a suspended account, leaves no tray or analytics consent behind.
watchAccountLeaves();

// A screen that throws while rendering shows a recovery screen instead of closing the app.
export { RootErrorBoundary as ErrorBoundary } from '@/providers/AppErrorBoundary';

// Keep the native splash up until fonts + session restore settle.
void SplashScreen.preventAutoHideAsync();

const pageLayout = pageColumn(['(onboarding)', '(auth)', '(public)', '(main)']);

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
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const authStatus = useAuthStore((s) => s.status);
  const onboardingHydrated = useOnboardingStore((s) => s.hydrated);
  const updateRequired = useClientUpdateStore((s) => s.required);
  const [handledTapsLoaded, setHandledTapsLoaded] = useState(false);
  useSessionRestoreRetry();

  useEffect(() => {
    void bootstrapSession();
    void useOnboardingStore.getState().hydrate();
    void useShareDraftStore.getState().hydrate();
    void useMunicipalFilterStore.getState().hydrate();
    void initProductAnalytics();
    // The taps routed before a restart, so that none of them opens again (#686).
    void loadHandledNotificationTaps().finally(() => setHandledTapsLoaded(true));
    // A push token that a sign-out could not give up yet (offline) is given up now (MAUTH-12).
    void resumePushTokenRelease();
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

  // Without room to copy them (a full phone) the system font is used, not the splash for ever.
  const ready = (fontsLoaded || fontError !== null) && authStatus !== 'bootstrapping' && onboardingHydrated;

  useEffect(() => {
    if (ready) {
      void SplashScreen.hideAsync();
    }
  }, [ready]);

  // Register the push token once a session exists (the endpoint is per-user).
  // Fails soft where remote push is unavailable (e.g. Expo Go).
  useEffect(() => {
    if (authStatus !== 'authenticated') return undefined;
    void registerForPushNotifications();
    void sendUnsentLocale();
    // A failed registration is tried again when the app returns to the foreground (with a
    // back-off inside the service); it does nothing once registered.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void registerForPushNotifications({ retry: true });
        void sendUnsentLocale();
      }
    });
    return () => sub.remove();
  }, [authStatus]);

  // Notification taps (including the cold-start one) deep-link into an
  // allow-listed route for the current role set. Each tap is routed once (#686):
  // - One listener for the app's lifetime. It subscribes once the Stack is mounted (a route pushed
  //   before the navigator exists throws) and the taps routed before a restart are loaded. The page
  //   that asks for an update takes the Stack's place, so a tap waits while it shows.
  // - A tap opens only for a signed-in session, with the roles read as it opens. A session refresh
  //   replaces `user` (about every 15 minutes) and subscribes nothing again.
  // - A tap made while signed out or suspended is dropped, so it never opens for whoever signs in
  //   next. One made while the session is still being restored waits for the outcome.
  const pendingTap = useRef<string | null>(null);
  const openPendingTap = useCallback(() => {
    const route = pendingTap.current;
    if (route === null || useClientUpdateStore.getState().required) return;
    const { status, user } = useAuthStore.getState();
    if (status === 'authenticated' && user) {
      pendingTap.current = null;
      const guarded = guardNotificationRoute(route, user.roles ?? []);
      if (guarded) {
        router.push(guarded);
      }
    } else if (status === 'anonymous' || status === 'suspended') {
      pendingTap.current = null;
    }
  }, [router]);
  const tapsReady = ready && handledTapsLoaded && !updateRequired;
  useEffect(() => {
    if (!tapsReady) return undefined;
    return addNotificationTapListener((route) => {
      pendingTap.current = route;
      openPendingTap();
    });
  }, [tapsReady, openPendingTap]);
  useEffect(() => {
    openPendingTap();
  }, [authStatus, updateRequired, openPendingTap]);

  // The unread count on the app icon, where the platform shows one (#686).
  useAppIconUnreadBadge(authStatus);

  if (!ready) {
    return null;
  }

  if (updateRequired) {
    return (
      <View style={styles.root}>
        <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
        <UpdateRequiredScreen />
      </View>
    );
  }

  // Every touch keeps the current screen's active time running (it stops a minute after the last
  // interaction). The touch bubbles here from any screen, map included; nothing is captured.
  return (
    <View style={styles.root} onTouchStart={noteAnalyticsInteraction}>
      <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenLayout={pageLayout}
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
        <Stack.Screen name="session-restore" />
      </Stack>
      {/* Floating overlay pill — rendered after the Stack so it paints on top. */}
      <FloatingOfflinePill />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
