import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { UserPreference } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Toggle } from '@/components/ui/Toggle';
import { meKeys } from '@/data/keys';
import { myPreferencesQueryOptions } from '@/data/query-options/me';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { usersApi } from '@/services/api';
import {
  getProductAnalyticsConsent,
  setProductAnalyticsConsent,
} from '@/services/productAnalytics';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

export default function PreferencesScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const { colors } = theme;
  const [analyticsOptIn, setAnalyticsOptIn] = useState(
    () => getProductAnalyticsConsent() === 'granted',
  );

  const prefs = useQuery(myPreferencesQueryOptions());
  const prefsState = queryScreenState(prefs);

  const update = useMutation({
    mutationFn: (body: Parameters<typeof usersApi.updateMyPreferences>[0]) =>
      usersApi.updateMyPreferences(body),
    onSuccess: (updated: UserPreference) => {
      queryClient.setQueryData(meKeys.preferences(), updated);
      toast.show(t('profile.prefs.saved'), 'success');
    },
    onError: (error) => toast.show(describeApiError(error, t).message, 'error'),
  });

  const analyticsLabel =
    locale === 'tr'
      ? 'Anonim ürün analitikleri (isteğe bağlı)'
      : 'Anonymous product analytics (optional)';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.prefs.title')} />
      {prefsState === 'offline' || prefsState === 'error' ? (
        <QueryFailureState
          state={prefsState}
          error={prefs.error}
          title={t('profile.prefs.loadError')}
          onRetry={() => void prefs.refetch()}
        />
      ) : prefsState === 'loading' || !prefs.data ? (
        <View style={styles.loading}>
          <Skeleton height={72} radius={16} />
          <Skeleton height={110} radius={16} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
          <Card style={styles.card}>
            <View style={styles.rowBetween}>
              <View style={styles.rowLabels}>
                <AppText variant="titleMd">{t('profile.prefs.enabled')}</AppText>
                <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                  {t('profile.prefs.enabledHint')}
                </AppText>
              </View>
              <Toggle
                value={prefs.data.notificationsEnabled}
                onValueChange={(value) => update.mutate({ notificationsEnabled: value })}
                accessibilityLabel={t('profile.prefs.enabled')}
              />
            </View>
          </Card>

          <Card style={styles.card}>
            <View style={styles.rowBetween}>
              <View style={styles.rowLabels}>
                <AppText variant="titleMd">{analyticsLabel}</AppText>
              </View>
              <Toggle
                value={analyticsOptIn}
                onValueChange={(value) => {
                  setAnalyticsOptIn(value);
                  void setProductAnalyticsConsent(value ? 'granted' : 'denied');
                }}
                accessibilityLabel={analyticsLabel}
                testID="product-analytics-consent"
              />
            </View>
          </Card>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 8, gap: 12 },
  card: { gap: 10 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowLabels: { flex: 1, gap: 3 },
});
