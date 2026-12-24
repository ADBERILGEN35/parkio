import { useMemo, useState } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { joinNotificationPages, replaceNotification } from '@parkio/api-client';
import { isUnreadNotification, type AppNotification, type NotificationType } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { AppText } from '@/components/ui/AppText';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { PressableScale } from '@/components/ui/PressableScale';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpokenText } from '@/components/ui/Spoken';
import { notificationsKeys } from '@/data/keys';
import {
  NOTIFICATIONS_REFRESH_MS,
  myNotificationsQueryOptions,
  type NotificationPages,
} from '@/data/query-options/notifications';
import { useSessionMutation } from '@/data/useSessionMutation';
import { appealRouteFor } from '@/features/moderation/appealRoute';
import { isSmartReturnOutcome, SMART_RETURN_OUTCOME_ROUTE } from '@/features/smart-return/returnOutcome';
import { isModerationNotification, localizeNotification } from '@/features/notifications/localizeNotification';
import { ownedDeeplinkRoute } from '@/features/notifications/ownedDeeplinkRoute';
import { useUnreadNotificationCount } from '@/features/notifications/unreadNotifications';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { formatRelative } from '@/lib/time';
import { notificationsApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';

type Filter = 'all' | 'unread' | 'moderation' | 'gamification';

const FILTER_RULES: Record<Exclude<Filter, 'all' | 'unread'>, (item: AppNotification) => boolean> = {
  moderation: isModerationNotification,
  gamification: (item) => item.type === 'LEVEL_UP' || item.type === 'POINT_EARNED',
};

const TYPE_ICON: Record<NotificationType, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  NEARBY_PARKING: 'map-marker-radius-outline',
  LEVEL_UP: 'chevron-double-up',
  POINT_EARNED: 'star-four-points-outline',
  WARNING: 'alert-outline',
  SYSTEM: 'information-outline',
  SMART_RETURN_PROMPT: 'home-clock-outline',
  SMART_RETURN_AVAILABLE: 'home-map-marker',
};

/** In-app deep link per type/metadata (backend also sends `metadata.deeplink`). */
function routeFor(notification: AppNotification): string {
  // A decision about the user names its case: open that case's appeal (#667).
  const appealRoute = appealRouteFor(notification.metadata?.caseId);
  if (appealRoute) return appealRoute;
  const deeplink = notification.metadata?.deeplink ?? '';
  // The return notification opens the map on the return outcome, ahead of the morning prompt (#780).
  if (isSmartReturnOutcome(notification.type, deeplink)) {
    return SMART_RETURN_OUTCOME_ROUTE;
  }
  if (deeplink.includes('parkingSession=active') || deeplink.startsWith('/map')) {
    return '/(main)/(tabs)/map';
  }
  // The server links every loss of points to the reports; the reason is on the page of the points.
  if (notification.metadata?.messageKey === 'pointsDeducted') return '/(main)/impact';
  if (deeplink === '/reports') return '/(main)/reports';
  const owned = ownedDeeplinkRoute(deeplink);
  if (owned) return owned;
  switch (notification.type) {
    case 'LEVEL_UP':
    case 'POINT_EARNED':
      return '/(main)/impact';
    case 'SMART_RETURN_PROMPT':
      return '/(main)/smart-return';
    case 'SMART_RETURN_AVAILABLE':
    case 'NEARBY_PARKING':
      return '/(main)/(tabs)/map';
    case 'WARNING':
      return '/(main)/reports';
    case 'SYSTEM':
      if (deeplink.includes('parkingSession')) return '/(main)/(tabs)/map';
      // A published share whose link this build cannot use still leads to the owner's spots.
      return notification.metadata?.messageKey === 'spotPublished'
        ? '/(main)/(tabs)/my-spots'
        : '/(main)/reports';
    default:
      // A type the server learned after this version.
      return '/(main)/(tabs)/map';
  }
}

export default function NotificationsScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<Filter>('all');
  const now = useNowTick(60_000);
  const { colors } = theme;

  const query = useInfiniteQuery({
    ...myNotificationsQueryOptions(),
    refetchInterval: NOTIFICATIONS_REFRESH_MS,
  });
  // The badge's count, fetched with the list. It also covers older ones the list has not loaded.
  const unreadCount = useUnreadNotificationCount({ withList: true });

  const markRead = useSessionMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onSuccess: (updated) => {
      queryClient.setQueryData<NotificationPages>(
        notificationsKeys.all,
        (current) => current && { ...current, pages: replaceNotification(current.pages, updated) },
      );
      // The count comes from the server, which now counts one fewer.
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.unreadCount() });
    },
  });

  /**
   * One request marks every unread notification read on the server, the older ones the list has not
   * loaded included, so the count reaches zero. Then the list and the count are fetched again.
   * When it fails, the screen says why under the action, which stays to try again (#753).
   */
  const markAllRead = useSessionMutation({
    mutationFn: () => notificationsApi.markAllRead(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationsKeys.all }),
  });
  /** Why mark all read failed, with the trace id support asks for, as on the sign-in form (#771). */
  const markAllReadFailure = markAllRead.isError ? describeApiError(markAllRead.error, t) : null;

  const state = queryScreenState(query);
  const pages = query.data?.pages;
  const notifications = useMemo(() => joinNotificationPages(pages ?? []), [pages]);
  const unread = useMemo(() => notifications.filter(isUnreadNotification), [notifications]);

  const filtered = useMemo(() => {
    switch (filter) {
      case 'all':
        return notifications;
      case 'unread':
        return unread;
      default:
        return notifications.filter(FILTER_RULES[filter]);
    }
  }, [notifications, unread, filter]);

  // Offered while anything is unread, the ones shown or older ones the server still counts.
  const canMarkAllRead = (unreadCount ?? 0) > 0 || unread.length > 0;

  const open = (notification: AppNotification) => {
    if (isUnreadNotification(notification)) {
      markRead.mutate(notification.id);
    }
    router.push(routeFor(notification));
  };

  // The spinner is for the user's own pull only, not for the interval and focus refetches.
  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    void Promise.allSettled([
      query.refetch(),
      queryClient.refetchQueries({ queryKey: notificationsKeys.unreadCount() }),
    ]).finally(() => setPulling(false));
  };

  /** What an empty list says; while older ones are not loaded, that these are not all of them. */
  const emptyTitle = () => {
    const olderUnread = unreadCount ?? 0;
    if (filter === 'unread' && olderUnread === 0) return t('notifications.emptyUnread');
    if (filter === 'unread' && query.hasNextPage) {
      return olderUnread === 1
        ? t('notifications.unreadAmongOlderOne')
        : t('notifications.unreadAmongOlder', { count: olderUnread });
    }
    if (filter === 'unread') {
      // A server without paging: the count says there are older ones, the list cannot show them.
      return olderUnread === 1
        ? t('notifications.olderUnreadOne')
        : t('notifications.olderUnread', { count: olderUnread });
    }
    return query.hasNextPage ? t('notifications.emptyFilterSoFar') : t('notifications.empty');
  };

  // Not while it is tried again, so that a second failure is spoken too.
  const olderError =
    query.isFetchNextPageError && !query.isFetchingNextPage ? t('notifications.loadOlderError') : null;
  useAnnounceOnIos(olderError);

  const loadedCount = (count: number) => t('notifications.loadedCount', { count });
  /** Says how many are loaded now, to a screen reader too; an arrival later changes the line silently. */
  const loadOlder = async () => {
    const shown = pages?.length ?? 0;
    const { data } = await query.fetchNextPage();
    // Still as many when it failed, or when a refresh or leaving the screen cancelled it.
    if (data && data.pages.length > shown) {
      AccessibilityInfo.announceForAccessibility(loadedCount(joinNotificationPages(data.pages).length));
    }
  };

  // Under an empty filter the line would contradict the text above it.
  const showsLoaded = (pages?.length ?? 0) > 1 && filtered.length > 0;
  const olderNotifications =
    query.hasNextPage || showsLoaded ? (
      <View style={styles.older}>
        {showsLoaded ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {loadedCount(notifications.length)}
          </AppText>
        ) : null}
        {olderError ? (
          <AppText
            variant="bodySm"
            color={colors.error}
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
          >
            {olderError}
          </AppText>
        ) : null}
        {query.hasNextPage ? (
          <Button
            label={t('notifications.loadOlder')}
            variant="tonal"
            size="sm"
            loading={query.isFetchingNextPage}
            // Loading older ones would cancel the refetch that shows them all read.
            disabled={markAllRead.isPending}
            onPress={() => void loadOlder()}
          />
        ) : null}
      </View>
    ) : null;

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: t('notifications.filter.all') },
    { key: 'unread', label: t('notifications.filter.unread') },
    { key: 'moderation', label: t('notifications.filter.moderation') },
    { key: 'gamification', label: t('notifications.filter.gamification') },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('notifications.title')} />
      <View style={styles.filters}>
        {filters.map((item) => (
          <Chip
            key={item.key}
            label={item.label}
            size="sm"
            selected={filter === item.key}
            onPress={() => setFilter(item.key)}
          />
        ))}
      </View>
      {canMarkAllRead && (
        <View style={styles.markAll}>
          <Button
            label={t('notifications.markAllRead')}
            variant="ghost"
            size="sm"
            block={false}
            loading={markAllRead.isPending}
            onPress={() => markAllRead.mutate()}
          />
          {markAllReadFailure ? (
            <>
              <SpokenText
                variant="bodySm"
                color={colors.error}
                accessibilityRole="alert"
                style={styles.markAllError}
              >
                {`${t('notifications.markAllReadError')} ${markAllReadFailure.message}`.trim()}
              </SpokenText>
              {markAllReadFailure.traceId ? (
                <AppText
                  variant="labelSm"
                  color={colors.outline}
                  numberOfLines={1}
                  style={styles.markAllTrace}
                >
                  {t('common.error.trace', { id: markAllReadFailure.traceId })}
                </AppText>
              ) : null}
            </>
          ) : null}
        </View>
      )}

      {state === 'loading' ? (
        <View style={styles.loading}>
          <Skeleton height={72} radius={14} />
          <Skeleton height={72} radius={14} />
          <Skeleton height={72} radius={14} />
        </View>
      ) : state !== 'ready' ? (
        <QueryFailureState
          state={state}
          error={query.error}
          title={t('notifications.loadError')}
          onRetry={() => void query.refetch()}
        />
      ) : filtered.length === 0 ? (
        <>
          <EmptyState title={emptyTitle()} />
          {olderNotifications ? <View style={styles.list}>{olderNotifications}</View> : null}
        </>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 28 }]}
          refreshing={pulling}
          onRefresh={refresh}
          ListFooterComponent={olderNotifications}
          renderItem={({ item }) => {
            const isUnread = isUnreadNotification(item);
            const copy = localizeNotification(item, t);
            return (
              <PressableScale
                scaleTo={0.98}
                onPress={() => open(item)}
                accessibilityRole="button"
                // No other screen shows the text, so a screen reader hears it here.
                accessibilityLabel={`${copy.title}. ${copy.body}`}
                accessibilityValue={{
                  text: [
                    isUnread ? t('notifications.filter.unread') : null,
                    formatRelative(item.createdAt, now, locale),
                  ]
                    .filter(Boolean)
                    .join(', '),
                }}
              >
                <View
                  style={[
                    styles.card,
                    { backgroundColor: colors.surface },
                    theme.mode === 'light' ? styles.cardShadow : null,
                  ]}
                >
                  {isUnread && <View style={[styles.accent, { backgroundColor: colors.primary }]} />}
                  <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
                    <MaterialCommunityIcons name={TYPE_ICON[item.type] ?? 'bell-outline'} size={18} color={colors.primaryInk} />
                  </View>
                  <View style={styles.cardLabels}>
                    <AppText
                      variant="bodyMd"
                      numberOfLines={1}
                      style={isUnread ? styles.unreadTitle : undefined}
                    >
                      {copy.title}
                    </AppText>
                    <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                      {copy.body}
                    </AppText>
                    <AppText variant="labelSm" color={colors.outline}>
                      {formatRelative(item.createdAt, now, locale)}
                    </AppText>
                  </View>
                  <MaterialCommunityIcons name="chevron-right" size={18} color={colors.outline} />
                </View>
              </PressableScale>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingBottom: 6 },
  markAll: { alignItems: 'flex-end', paddingHorizontal: 14 },
  markAllError: { paddingHorizontal: 6, paddingBottom: 4, textAlign: 'right' },
  // As the sign-in form shows a trace id (TextField).
  markAllTrace: { paddingHorizontal: 6, paddingBottom: 4, fontFamily: 'Courier' },
  loading: { padding: 20, gap: 10 },
  list: { padding: 20, paddingTop: 8, gap: 10 },
  older: { gap: 6, paddingTop: 4 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    overflow: 'hidden',
  },
  cardShadow: {
    shadowColor: '#000000',
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 1,
  },
  accent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3 },
  iconBubble: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardLabels: { flex: 1, gap: 2 },
  unreadTitle: { fontFamily: 'Inter_600SemiBold' },
});
