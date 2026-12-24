import { Redirect, Stack } from 'expo-router';
import { pageColumn } from '@/components/layout/pageColumn';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

const pageLayout = pageColumn();

export default function OnboardingLayout() {
  const theme = useTheme();
  const authStatus = useAuthStore((s) => s.status);

  if (authStatus === 'authenticated') {
    return <Redirect href="/(main)/(tabs)/map" />;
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
