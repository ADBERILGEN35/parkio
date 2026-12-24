import { Redirect, Stack, usePathname } from 'expo-router';
import { pageColumn } from '@/components/layout/pageColumn';
import { peekPendingAuthGateIntent } from '@/features/auth/authGateIntents';
import { resolvePostLoginHref } from '@/features/auth/resolvePostLoginHref';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

/** Opened from a mail: they also work on a phone where somebody is signed in (D-D6). */
const MAIL_LINK_PATHS: readonly string[] = ['/reset-password', '/verify-email'];

const pageLayout = pageColumn();

export default function AuthLayout() {
  const theme = useTheme();
  const status = useAuthStore((s) => s.status);
  const fromMail = MAIL_LINK_PATHS.includes(usePathname());
  const authStatus = fromMail ? 'anonymous' : status;

  if (authStatus === 'authenticated') {
    // Honor pending AuthGate resume (e.g. facility-detail) instead of always map.
    // Peek only — login clears after a successful adoptSession.
    return <Redirect href={resolvePostLoginHref(peekPendingAuthGateIntent())} />;
  }
  if (authStatus === 'suspended') {
    return <Redirect href="/(main)/suspended" />;
  }
  if (authStatus === 'restorePending') {
    // The stored session may still be valid: no second sign-in until it is restored or gone.
    return <Redirect href="/session-restore" />;
  }

  return (
    <Stack
      screenLayout={pageLayout}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.colors.background },
        animation: 'slide_from_right',
      }}
    />
  );
}
