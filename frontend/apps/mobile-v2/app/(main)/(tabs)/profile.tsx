import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { hasAdminRole, hasPrivilegedRole } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { ListRow } from '@/components/ui/ListRow';
import { OptionSheet } from '@/components/ui/OptionSheet';
import { SpokenText } from '@/components/ui/Spoken';
import { TrustRing, trustBandOf } from '@/components/ui/TrustRing';
import { appConfig } from '@/config/env';
import { meKeys } from '@/data/keys';
import {
  accountDeletionStatusQueryOptions,
  myProfileQueryOptions,
  myStatsQueryOptions,
} from '@/data/query-options/me';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { UnreadCountBadge } from '@/features/notifications/UnreadCountBadge';
import { useUnreadNotificationCount } from '@/features/notifications/unreadNotifications';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatDate } from '@/lib/time';
import { useToast } from '@/providers/ToastProvider';
import { chooseAccountLocale } from '@/services/accountLocale';
import { signOut } from '@/services/auth';
import { unregisterPushToken } from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';
import { useAppearance, type AppearancePreference } from '@/theme/ThemeProvider';
import { useTheme } from '@/theme/ThemeProvider';

const REFRESHED_KEYS = [meKeys.profile(), meKeys.stats()];

/** Profile hub (brief §12.9): identity + trust/level/points + settings rail. */
export default function ProfileScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale, setLocale } = useLocale();
  const appearance = useAppearance();
  const router = useRouter();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const [signOutAllConfirm, setSignOutAllConfirm] = useState(false);
  const [signingOutAll, setSigningOutAll] = useState(false);
  const [languageSheet, setLanguageSheet] = useState(false);
  const [appearanceSheet, setAppearanceSheet] = useState(false);
  const { colors } = theme;

  const profile = useQuery(myProfileQueryOptions());
  const stats = useQuery(myStatsQueryOptions());
  useRefreshOnFocus(REFRESHED_KEYS);
  const deletionOffered = useQuery(accountDeletionStatusQueryOptions());
  // The tab stays mounted, so a visit asks again only here; the first one asks by itself.
  const askWhetherDeletionIsOffered = deletionOffered.refetch;
  const deletionKnown = deletionOffered.data !== undefined;
  const visited = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (visited.current && !deletionKnown) void askWhetherDeletionIsOffered({ cancelRefetch: false });
      visited.current = true;
    }, [askWhetherDeletionIsOffered, deletionKnown]),
  );
  const unread = useUnreadNotificationCount();

  const roles = user?.roles ?? [];
  const staff = hasPrivilegedRole(roles);
  const admin = hasAdminRole(roles);
  const displayName = profile.data?.displayName?.trim() || user?.email || '·';

  const doSignOut = async (allDevices: boolean) => {
    await unregisterPushToken();
    const { allDevicesRevoked } = await signOut({ allDevices });
    if (allDevices && !allDevicesRevoked) {
      toast.show(t('profile.signOutAllFailed'), 'error');
    }
    router.replace('/(onboarding)/welcome');
  };

  // The dialog stays open, busy, while the server revokes every session (#665).
  const signOutAllDevices = async () => {
    setSigningOutAll(true);
    try {
      await doSignOut(true);
    } finally {
      setSigningOutAll(false);
      setSignOutAllConfirm(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Identity hero */}
        <View style={styles.hero}>
          <Avatar name={displayName} size={64} />
          <View style={styles.heroLabels}>
            <AppText variant="headlineMd" numberOfLines={1}>
              {displayName}
            </AppText>
            <AppText variant="bodySm" color={colors.onSurfaceVariant} numberOfLines={1}>
              {user?.email}
            </AppText>
            {profile.data?.createdAt ? (
              <AppText variant="labelSm" color={colors.outline}>
                {t('profile.memberSince', { date: formatDate(profile.data.createdAt, locale) })}
              </AppText>
            ) : null}
          </View>
        </View>

        {/* Trust / level / points */}
        <View style={styles.statsRow}>
          <Card tone={1} shadow={false} padding={12} style={styles.statTile}>
            {stats.data ? (
              <>
                <TrustRing score={stats.data.trustScore} size={52} strokeWidth={4} />
                <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
                  {t(`trust.${trustBandOf(stats.data.trustScore)}`)}
                </AppText>
              </>
            ) : (
              <View accessible style={styles.statTileContent}>
                <AppText variant="headlineMd" tabular>
                  —
                </AppText>
                <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                  {t('profile.stats.trust')}
                </AppText>
              </View>
            )}
          </Card>
          <Card tone={1} shadow={false} padding={12} style={styles.statTile}>
            {/* One stop per tile, with its name: "Seviye 3", not "3" then "Seviye" (MPROF-10). */}
            <View
              accessible
              accessibilityLabel={stats.data ? `${t('profile.stats.level')} ${stats.data.currentLevel}` : undefined}
              style={styles.statTileContent}
            >
              <AppText variant="headlineMd" tabular>
                {stats.data?.currentLevel ?? '—'}
              </AppText>
              <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                {t('profile.stats.level')}
              </AppText>
            </View>
          </Card>
          <Card tone={1} shadow={false} padding={12} style={styles.statTile}>
            <View
              accessible
              accessibilityLabel={stats.data ? `${stats.data.totalPoints} ${t('common.points')}` : undefined}
              style={styles.statTileContent}
            >
              <AppText variant="headlineMd" tabular>
                {stats.data?.totalPoints ?? '—'}
              </AppText>
              <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                {t('profile.stats.points')}
              </AppText>
            </View>
          </Card>
        </View>
        {stats.data ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('profile.stats.trustNote')}
          </AppText>
        ) : null}
        {stats.isError && !stats.data ? (
          <View style={styles.statsError}>
            <SpokenText
              variant="bodySm"
              color={colors.error}
              accessibilityRole="alert"
              style={styles.statsErrorText}
            >
              {t('profile.stats.loadError')}
            </SpokenText>
            <Button
              label={t('common.retry')}
              variant="tonal"
              size="sm"
              block={false}
              loading={stats.isFetching}
              onPress={() => void stats.refetch()}
            />
          </View>
        ) : null}

        {/* Account */}
        <Card style={styles.menuCard}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('profile.section.account')}
          </AppText>
          <ListRow icon="account-outline" label={t('profile.menu.account')} onPress={() => router.push('/(main)/profile/edit')} />
          <ListRow icon="car-outline" label={t('profile.menu.vehicle')} onPress={() => router.push('/(main)/profile/vehicle')} />
          <ListRow icon="history" label={t('profile.menu.parkingHistory')} onPress={() => router.push('/(main)/profile/parking-history')} />
          {appConfig.features.smartParkingAssistant && (
            <ListRow icon="bookmark-outline" label={t('profile.menu.savedPlaces')} onPress={() => router.push('/(main)/profile/saved-places')} />
          )}
          <ListRow icon="tune-variant" label={t('profile.menu.notifications')} onPress={() => router.push('/(main)/profile/preferences')} />
          {appConfig.features.smartReturn && (
            <ListRow icon="home-clock-outline" label={t('profile.menu.smartReturn')} sublabel={appConfig.appEnv !== 'production' ? t('smartReturn.beta') : undefined} onPress={() => router.push('/(main)/smart-return')} />
          )}
          <ListRow icon="lock-outline" label={t('profile.menu.changePassword')} onPress={() => router.push('/(main)/profile/change-password')} />
          {/* Only while the server offers deletion; no word about it otherwise. */}
          {deletionKnown && (
            <ListRow
              icon="account-remove-outline"
              label={t('accountDeletion.entry')}
              onPress={() => router.push('/(main)/profile/delete-account')}
              danger
            />
          )}
        </Card>

        {/* App */}
        <Card style={styles.menuCard}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('profile.section.app')}
          </AppText>
          <ListRow icon="radar" label={t('profile.menu.impact')} onPress={() => router.push('/(main)/impact')} />
          <ListRow
            icon="bell-badge-outline"
            label={t('notifications.title')}
            accessibilityLabel={
              unread
                ? `${t('notifications.title')}, ${t('notifications.unreadCount', { count: unread })}`
                : undefined
            }
            trailing={<UnreadCountBadge count={unread} />}
            onPress={() => router.push('/(main)/notifications')}
          />
          <ListRow icon="flag-outline" label={t('profile.menu.reports')} onPress={() => router.push('/(main)/reports')} />
          <ListRow
            icon="translate"
            label={t('profile.menu.language')}
            sublabel={t(`onboarding.language.${locale}`)}
            onPress={() => setLanguageSheet(true)}
          />
          <ListRow
            icon="theme-light-dark"
            label={t('profile.menu.appearance')}
            sublabel={t(`profile.appearance.${appearance.preference}`)}
            onPress={() => setAppearanceSheet(true)}
          />
          <ListRow icon="information-outline" label={t('profile.menu.about')} onPress={() => router.push('/(main)/profile/about')} />
        </Card>

        {/* Staff */}
        {staff && (
          <Card style={styles.menuCard}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('profile.section.staff')}
            </AppText>
            <ListRow icon="shield-account-outline" label={t('profile.menu.moderationQueue')} onPress={() => router.push('/(main)/moderation')} />
            {admin && (
              <ListRow icon="chart-box-outline" label={t('profile.menu.analytics')} onPress={() => router.push('/(main)/moderation/analytics')} />
            )}
          </Card>
        )}

        {/* Sign out */}
        <Card style={styles.menuCard}>
          <ListRow icon="logout" label={t('profile.signOut')} onPress={() => void doSignOut(false)} showChevron={false} />
          <ListRow
            icon="cellphone-remove"
            label={t('profile.signOutAll')}
            onPress={() => setSignOutAllConfirm(true)}
            showChevron={false}
            danger
          />
        </Card>
      </ScrollView>

      <OptionSheet
        visible={languageSheet}
        onClose={() => setLanguageSheet(false)}
        title={t('profile.menu.language')}
        options={[
          { value: 'tr', label: 'Türkçe' },
          { value: 'en', label: 'English' },
        ]}
        selected={locale}
        onSelect={(value) => {
          setLocale(value);
          setLanguageSheet(false);
          // The account's language too, so emails and pushes follow it.
          void chooseAccountLocale(value);
        }}
      />
      <OptionSheet
        visible={appearanceSheet}
        onClose={() => setAppearanceSheet(false)}
        title={t('profile.menu.appearance')}
        options={(['system', 'light', 'dark'] as AppearancePreference[]).map((value) => ({
          value,
          label: t(`profile.appearance.${value}`),
        }))}
        selected={appearance.preference}
        onSelect={(value) => {
          appearance.setPreference(value);
          setAppearanceSheet(false);
        }}
      />
      <ConfirmModal
        visible={signOutAllConfirm}
        title={t('profile.signOutAll')}
        body={t('profile.signOutAllConfirm')}
        confirmLabel={t('profile.signOutAll')}
        cancelLabel={t('common.cancel')}
        confirmVariant="destructive"
        loading={signingOutAll}
        onConfirm={() => void signOutAllDevices()}
        onCancel={() => setSignOutAllConfirm(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 20, gap: 14, paddingBottom: 32 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 8 },
  heroLabels: { flex: 1, gap: 2 },
  statsRow: { flexDirection: 'row', gap: 8 },
  statsError: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statsErrorText: { flex: 1 },
  statTile: { flex: 1, alignItems: 'center', gap: 6, justifyContent: 'center' },
  statTileContent: { alignSelf: 'stretch', alignItems: 'center', gap: 6 },
  menuCard: { gap: 2 },
});
