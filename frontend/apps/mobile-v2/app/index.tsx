import { Redirect } from 'expo-router';
import { appConfig } from '@/config/env';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';

/**
 * Entry router. Root layout blocks render until bootstrap settles, so the
 * decision here is synchronous: first-run → onboarding; signed-in → map;
 * suspended → the suspended wall; a restore still pending → its waiting screen;
 * anonymous post-onboarding → public Explore.
 */
export default function Index() {
  const authStatus = useAuthStore((s) => s.status);
  const sessionEnded = useAuthStore((s) => s.sessionEndReason !== null);
  const onboardingCompleted = useOnboardingStore((s) => s.completed);

  if (authStatus === 'suspended') {
    return <Redirect href="/(main)/suspended" />;
  }
  if (authStatus === 'restorePending') {
    return <Redirect href="/session-restore" />;
  }
  if (authStatus === 'authenticated') {
    return <Redirect href="/(main)/(tabs)/map" />;
  }
  // A restore the server refused: sign-in says the session ended.
  if (sessionEnded) {
    return <Redirect href="/(auth)/login" />;
  }
  if (!onboardingCompleted) {
    return <Redirect href="/(onboarding)/language" />;
  }
  // A build without anonymous Explore starts at sign-in, not at its unavailable screen (#679).
  if (!appConfig.features.publicExplore) {
    return <Redirect href="/(auth)/login" />;
  }
  return <Redirect href="/(public)/explore" />;
}
