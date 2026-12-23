import { Redirect, useRouter } from 'expo-router';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { accountDeletionOutcome } from '@/features/account/deleteAccount';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { useT } from '@/i18n/LocaleProvider';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';

/** Shown once, signed out, after an account deletion was asked for. */
export default function AccountDeletionScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const outcome = useAuthStore(accountDeletionOutcome);

  if (!outcome) {
    return <Redirect href="/(auth)/login" />;
  }
  const started = outcome === 'started';
  return (
    <AuthScreen
      title={t(started ? 'accountDeletion.startedTitle' : 'accountDeletion.sessionEndedTitle')}
      showBack={false}
    >
      <AppText variant="bodyLg" color={theme.colors.onSurfaceVariant}>
        {t(started ? 'accountDeletion.startedBody' : 'accountDeletion.sessionEndedBody')}
      </AppText>
      <Button label={t('auth.login.cta')} onPress={() => router.replace('/(auth)/login')} />
    </AuthScreen>
  );
}
