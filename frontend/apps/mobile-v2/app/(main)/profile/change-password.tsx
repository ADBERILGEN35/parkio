import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation } from '@tanstack/react-query';
import { isStrongPassword, isWithinPasswordByteLimit } from '@parkio/validation';
import { Button } from '@/components/ui/Button';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { TextField } from '@/components/ui/TextField';
import { PasswordChecklist } from '@/features/auth/PasswordChecklist';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { authApi } from '@/services/api';
import { signOut } from '@/services/auth';
import {
  hasPushRegistration,
  registerForPushNotifications,
  unregisterPushToken,
} from '@/services/pushNotifications';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

export default function ChangePasswordScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<{ message: string; traceId: string | null } | null>(null);
  // The auth service rejects passwords over 72 UTF-8 bytes (CL-F36): say so while typing.
  const newPasswordTooLong = !isWithinPasswordByteLimit(newPassword);

  // A successful change revokes every session on the server, this one included (#672). Like
  // web, the app then signs out and says why. This device's push token is released first, while
  // the session can still authorize that; a failed change takes back a registration it released
  // (only that one: registering anew could show the OS permission dialog after a typo).
  const change = useMutation({
    mutationFn: async () => {
      const released = hasPushRegistration();
      await unregisterPushToken();
      try {
        await authApi.changePassword({ currentPassword, newPassword });
      } catch (error) {
        if (released) {
          void registerForPushNotifications();
        }
        throw error;
      }
    },
    onSuccess: async () => {
      await signOut();
      toast.show(t('profile.password.changed'), 'success');
      router.replace('/(auth)/login');
    },
    onError: (raw) => setError(describeApiError(raw, t)),
  });

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.password.title')} />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <TextField
          label={t('profile.password.current')}
          password
          autoComplete="current-password"
          value={currentPassword}
          onChangeText={setCurrentPassword}
          error={error?.message ?? null}
          traceId={error?.traceId ?? null}
        />
        <View style={styles.newBlock}>
          <TextField
            label={t('profile.password.new')}
            password
            autoComplete="new-password"
            value={newPassword}
            onChangeText={setNewPassword}
            error={newPasswordTooLong ? t('auth.passwordTooLong') : null}
          />
          <PasswordChecklist password={newPassword} />
        </View>
        <Button
          label={t('common.save')}
          onPress={() => {
            setError(null);
            change.mutate();
          }}
          loading={change.isPending}
          disabled={currentPassword.length === 0 || newPasswordTooLong || !isStrongPassword(newPassword)}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 20, paddingTop: 8, gap: 16 },
  newBlock: { gap: 10 },
});
