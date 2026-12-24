import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, ScrollView, StyleSheet, View, type TextInput } from 'react-native';
import { Redirect, Stack, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
// eslint-disable-next-line no-restricted-imports -- deleteAccount ends the session and checks whose it is
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { TextField } from '@/components/ui/TextField';
import { accountDeletionStatusQueryOptions } from '@/data/query-options/me';
import { deleteAccount, isDeletionUnknown, isWrongPassword } from '@/features/account/deleteAccount';
import { useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { describeApiError } from '@/lib/apiErrors';
import { useTheme } from '@/theme/ThemeProvider';

const SECTIONS: readonly { title: TranslationKey; lines: readonly TranslationKey[] }[] = [
  {
    title: 'accountDeletion.goneTitle',
    lines: [
      'accountDeletion.goneProfile',
      'accountDeletion.goneParking',
      'accountDeletion.gonePhotos',
      'accountDeletion.gonePoints',
    ],
  },
  { title: 'accountDeletion.staysTitle', lines: ['accountDeletion.staysSpots'] },
  { title: 'accountDeletion.effectTitle', lines: ['accountDeletion.effect'] },
];

/** Deletes the account (PRIV-001): what goes and what stays, the password, and one button. */
export default function DeleteAccountScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = theme;
  const passwordRef = useRef<TextInput>(null);
  const sending = useRef(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<{ message: string; traceId: string | null; atField: boolean } | null>(null);
  const formError = error && !error.atField ? error : null;
  useAnnounceOnIos(formError?.message);
  const offered = useQuery(accountDeletionStatusQueryOptions());

  const deletion = useMutation({
    mutationFn: () => deleteAccount(password),
    onSuccess: ({ open }) => {
      if (open) router.replace(open);
    },
    onError: (raw) => {
      const described = describeApiError(raw, t);
      if (isWrongPassword(raw)) {
        setPassword('');
        setError({ ...described, message: t('accountDeletion.wrongPassword'), atField: true });
        passwordRef.current?.focus();
        return;
      }
      setError({
        ...described,
        message: isDeletionUnknown(raw) ? t('accountDeletion.unknown') : described.message,
        atField: false,
      });
    },
    onSettled: () => {
      sending.current = false;
    },
  });

  // The answer is said on this screen, and leaving would look as if the request had been taken
  // back: no way out until it is there (the request has a time limit).
  const pending = deletion.isPending;
  useEffect(() => {
    if (!pending) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, [pending]);

  const submit = () => {
    // Two presses can come before the button is drawn as busy.
    if (sending.current) return;
    sending.current = true;
    setError(null);
    deletion.mutate();
  };

  if (deletion.isIdle && !offered.data) {
    // The server does not offer deletion, or cannot say so now: the profile shows no entry either.
    if (offered.isError || offered.isPaused) return <Redirect href="/(main)/(tabs)/profile" />;
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <ScreenHeader title="" />
        <ActivityIndicator color={colors.primary} style={styles.loading} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <Stack.Screen options={{ gestureEnabled: !pending }} />
      <ScreenHeader title={t('accountDeletion.title')} showBack={!pending} />
      <KeyboardSpace>
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {SECTIONS.map(({ title, lines }) => (
            <Card key={title} style={styles.section}>
              <AppText variant="titleMd" accessibilityRole="header">
                {t(title)}
              </AppText>
              {lines.map((line) => (
                <View key={line} style={styles.line}>
                  {lines.length > 1 ? (
                    <View style={[styles.dot, { backgroundColor: colors.onSurfaceVariant }]} />
                  ) : null}
                  <AppText variant="bodyMd" color={colors.onSurfaceVariant} style={styles.lineText}>
                    {t(line)}
                  </AppText>
                </View>
              ))}
            </Card>
          ))}
          <TextField
            ref={passwordRef}
            label={t('accountDeletion.passwordLabel')}
            password
            autoComplete="current-password"
            textContentType="password"
            value={password}
            onChangeText={setPassword}
            error={error?.atField ? error.message : null}
            traceId={error?.atField ? error.traceId : null}
          />
          {formError ? (
            <View style={styles.formError} accessibilityLiveRegion="polite" accessibilityRole="alert">
              <AppText variant="bodyMd" color={colors.error}>
                {formError.message}
              </AppText>
              {formError.traceId ? (
                <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
                  {t('common.error.trace', { id: formError.traceId })}
                </AppText>
              ) : null}
            </View>
          ) : null}
          <View style={styles.actions}>
            <Button
              label={t('accountDeletion.submit')}
              variant="destructive"
              wrapLabel
              onPress={submit}
              loading={pending}
              disabled={password.length === 0}
            />
            <Button
              label={t('accountDeletion.cancel')}
              variant="ghost"
              onPress={() => (router.canGoBack() ? router.back() : router.replace('/(main)/(tabs)/profile'))}
              disabled={pending}
            />
          </View>
        </ScrollView>
      </KeyboardSpace>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { marginTop: 48 },
  scroll: { padding: 20, paddingTop: 8, gap: 16 },
  section: { gap: 8 },
  line: { flexDirection: 'row', gap: 10 },
  lineText: { flex: 1 },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 8 },
  formError: { gap: 4 },
  actions: { gap: 10 },
});
