import { Redirect, Stack, usePathname } from 'expo-router';
import { pageColumn } from '@/components/layout/pageColumn';
import { accountDeletionOutcome } from '@/features/account/deleteAccount';
import { useSpotLinkAfterSignIn } from '@/features/auth/authGateIntents';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

// Inside the signed-in shell the app's providers are still there: a failed screen keeps them.
export { AppErrorScreen as ErrorBoundary } from '@/providers/AppErrorBoundary';

const pageLayout = pageColumn(['(tabs)', 'share']);

/** Authenticated shell — everything inside requires a session. */
export default function MainLayout() {
  const theme = useTheme();
  const authStatus = useAuthStore((s) => s.status);
  const sessionEnded = useAuthStore((s) => s.sessionEndReason !== null);
  const deletionOutcome = useAuthStore(accountDeletionOutcome);
  const pathname = usePathname();
  useSpotLinkAfterSignIn(authStatus, pathname);

  if (authStatus === 'anonymous') {
    // The person asked for the deletion of the account: say what has become of that.
    if (deletionOutcome) {
      return <Redirect href="/(auth)/account-deletion" />;
    }
    // A session the server ended goes to sign-in, which says why; a user's own sign-out does not.
    if (sessionEnded) {
      return <Redirect href="/(auth)/login" />;
    }
    return <Redirect href="/(onboarding)/welcome" />;
  }
  if (authStatus === 'restorePending') {
    return <Redirect href="/session-restore" />;
  }
  // A 403 for an account that is not active (the gateway's ACCOUNT_NOT_ACTIVE, auth-service's
  // USER_NOT_ACTIVE) suspends the session while any screen is open: leave it for the wall.
  if (authStatus === 'suspended' && pathname !== '/suspended') {
    return <Redirect href="/(main)/suspended" />;
  }
  // A link to the wall must not tell an active person that the account is suspended.
  if (authStatus === 'authenticated' && pathname === '/suspended') {
    return <Redirect href="/(main)/(tabs)/map" />;
  }

  return (
    <Stack
      screenLayout={pageLayout}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.colors.background },
      }}
    >
      <Stack.Screen name="(tabs)" />
      <Stack.Screen
        name="share"
        options={{
          presentation: 'fullScreenModal',
          animation: 'slide_from_bottom',
          gestureEnabled: false,
        }}
      />
      <Stack.Screen name="spots/[id]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="facilities/[id]" options={{ animation: 'slide_from_right' }} />
    </Stack>
  );
}
