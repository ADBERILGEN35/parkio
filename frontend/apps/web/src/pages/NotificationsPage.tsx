import { joinNotificationPages, replaceNotification } from '@parkio/api-client';
import { isUnreadNotification, type AppNotification } from '@parkio/types';
import {
  Button,
  EmptyState,
  Icon,
  NotificationSkeleton,
  Surface,
  cn,
} from '@parkio/ui';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { MarkReadButton, NotificationItemCard } from '@/components/product/NotificationItemCard';
import { moveLostFocus } from '@/components/routeFocus';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { notificationsKeys } from '@/data/keys';
import {
  myNotificationsQueryOptions,
  unreadNotificationCountQueryOptions,
  type NotificationPages,
} from '@/data/query-options/notifications';
import '@/i18n/onDemandTexts';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { isModerationNotification } from '@/lib/localizeNotification';
import { resolveNotificationNavigation } from '@/lib/notificationDeepLinks';
import { ROUTE_IDS, buildRoutePath } from '@/routing/route-manifest';
import { useAuthStore } from '@/auth/store';

/**
 * Filter chips are a frontend-only view over the notifications loaded so far — they
 * group the real backend `NotificationType`s, they do not introduce new
 * categories or call new endpoints. "Moderation" = WARNING and the SYSTEM rows about a decision on
 * the user's own share or account; "Gamification" =
 * LEVEL_UP/POINT_EARNED.
 */
type NotificationFilter = 'all' | 'unread' | 'moderation' | 'gamification';

const FILTER_IDS: NotificationFilter[] = ['all', 'unread', 'moderation', 'gamification'];

function matchesFilter(notification: AppNotification, filter: NotificationFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'unread':
      return isUnreadNotification(notification);
    case 'moderation':
      return isModerationNotification(notification);
    case 'gamification':
      return notification.type === 'LEVEL_UP' || notification.type === 'POINT_EARNED';
  }
}

export function NotificationsPage() {
  const sdk = useParkioSdk();
  const { t } = useTranslation('parking');
  const queryClient = useQueryClient();
  const query = useInfiniteQuery(myNotificationsQueryOptions(sdk));
  const pages = query.data?.pages;
  const notifications = useMemo(() => pages && joinNotificationPages(pages), [pages]);
  // The nav badge's count, fetched again whenever the page opens, so the badge agrees with the list
  // it shows. It also covers older notifications the list has not loaded.
  const unreadCount = useQuery({
    ...unreadNotificationCountQueryOptions(sdk),
    refetchOnMount: 'always',
  });
  const markAllRead = useMutation({
    mutationFn: () => sdk.notificationsApi.markAllRead(),
    // The list and the count both changed: fetch them again before the button settles.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationsKeys.all }),
  });
  // Offered while anything is unread, the ones shown or older ones the server still counts.
  const canMarkAllRead =
    (unreadCount.data ?? 0) > 0 || (notifications?.some(isUnreadNotification) ?? false);

  // Once it has worked, the button is gone: the keyboard goes on from the heading beside it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pressedMarkAll = useRef(false);
  useEffect(() => {
    if (!pressedMarkAll.current) return;
    pressedMarkAll.current = false;
    if (headingRef.current) moveLostFocus(headingRef.current);
  }, [canMarkAllRead]);

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg flex min-w-0 flex-wrap items-end justify-between gap-sm">
        <div className="min-w-0">
          <h1
            ref={headingRef}
            className="m-0 break-words text-headline-lg-mobile text-on-surface md:text-headline-lg"
          >
            {t('notifications.title')}
          </h1>
          <p className="m-0 mt-xs text-body-md text-on-surface-variant">
            {t('notifications.description')}
          </p>
        </div>
        {canMarkAllRead ? (
          <Button
            variant="outline"
            onClick={() => {
              pressedMarkAll.current = true;
              markAllRead.mutate();
            }}
            busy={markAllRead.isPending}
          >
            <Icon name="done_all" className="text-[1.125rem] leading-none" />
            {markAllRead.isPending ? t('notifications.marking') : t('notifications.markAllRead')}
          </Button>
        ) : null}
      </header>

      {markAllRead.isError ? (
        <Surface level="card" className="mb-md p-lg">
          <FriendlyApiErrorMessage error={markAllRead.error} />
        </Surface>
      ) : null}

      {query.isPending ? (
        <NotificationSkeleton />
      ) : notifications === undefined ? (
        <Surface level="card" className="p-lg">
          <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
        </Surface>
      ) : notifications.length === 0 ? (
        <Surface level="card" className="p-lg">
          <EmptyState
            icon="notifications_off"
            title={t('notifications.emptyTitle')}
            description={t('notifications.emptyDescription')}
          />
        </Surface>
      ) : (
        <NotificationsBoard
          notifications={notifications}
          older={
            query.hasNextPage
              ? {
                  load: query.fetchNextPage,
                  loading: query.isFetchingNextPage,
                  // Loading older ones would cancel the refetch that shows them all read.
                  held: markAllRead.isPending,
                  // Not while it is tried again, so that a second failure is announced too.
                  error: query.isFetchNextPageError && !query.isFetchingNextPage ? query.error : null,
                }
              : null
          }
        />
      )}
    </div>
  );
}

interface OlderNotifications {
  load: () => Promise<{ hasNextPage: boolean }>;
  loading: boolean;
  /** Not to be asked for right now. */
  held: boolean;
  error: Error | null;
}

/** `older`: how to load the next page; null once every notification is loaded. */
function NotificationsBoard({
  notifications,
  older,
}: {
  notifications: AppNotification[];
  older: OlderNotifications | null;
}) {
  const { t } = useTranslation('parking');
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const footerRef = useRef<HTMLParagraphElement>(null);
  /** Whether "show older" has the focus, or had it when it went away. */
  const olderFocused = useRef(false);
  const olderInactive = older === null || older.loading || older.held;

  const loadOlder = async () => {
    if (olderInactive) return;
    const { hasNextPage } = await older.load();
    // The last page takes the button away: the line below it keeps the keyboard's place, unless the
    // user has gone somewhere else meanwhile.
    if (!hasNextPage && olderFocused.current) {
      footerRef.current?.focus({ preventScroll: true });
    }
  };

  const counts: Record<NotificationFilter, number> = {
    all: notifications.length,
    unread: notifications.filter((n) => matchesFilter(n, 'unread')).length,
    moderation: notifications.filter((n) => matchesFilter(n, 'moderation')).length,
    gamification: notifications.filter((n) => matchesFilter(n, 'gamification')).length,
  };

  const visible = notifications.filter((n) => matchesFilter(n, filter));
  const unread = visible.filter(isUnreadNotification);
  const read = visible.filter((n) => !isUnreadNotification(n));

  // A row marked as read moves to the earlier ones, or leaves the list of the unread, and its button
  // goes away with it. The keyboard follows the row, or stays at its place in the list, or below it.
  const boardRef = useRef<HTMLDivElement>(null);
  const markedRead = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    const marked = markedRead.current;
    if (!marked) return;
    markedRead.current = null;
    const rows = boardRef.current?.querySelectorAll<HTMLElement>('ul > li') ?? [];
    const place = [...unread, ...read].findIndex((n) => n.id === marked.id);
    const target = rows[place < 0 ? marked.index : place] ?? footerRef.current;
    if (target) moveLostFocus(target);
  });

  return (
    <div ref={boardRef} className="flex flex-col gap-md">
      {/* Filter chips wrap: in a row that scrolls sideways the last one would be out of sight on a phone. */}
      <div
        className="flex w-full min-w-0 flex-wrap gap-sm"
        role="group"
        aria-label={t('notifications.filterAria')}
      >
        {FILTER_IDS.map((id) => {
          const selected = filter === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected}
              onClick={() => setFilter(id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-xs rounded-full px-md py-2.5 min-h-11 text-label-md transition-colors duration-std',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                selected
                  ? 'border border-primary/20 bg-primary/10 text-primary'
                  : 'border border-outline-variant/40 bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container',
              )}
            >
              <span>{t(`notifications.filters.${id}`)}</span>
              <span
                className={cn(
                  'rounded-full px-xs text-label-sm',
                  selected ? 'bg-primary/15 text-primary' : 'bg-surface-container-high text-on-surface-variant',
                )}
              >
                {counts[id]}
              </span>
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <Surface level="card" className="p-lg">
          <EmptyState
            icon="filter_alt_off"
            title={t('notifications.filterEmptyTitle')}
            description={t(older ? 'notifications.filterEmptySoFar' : 'notifications.filterEmptyDescription')}
          />
        </Surface>
      ) : (
        <Surface level="card" className="flex flex-col gap-md p-md md:p-lg">
          {unread.length > 0 ? (
            <Group label={t('notifications.groupNew')} count={unread.length}>
              {unread.map((n, index) => (
                <NotificationItem
                  key={n.id}
                  notification={n}
                  onMarkedRead={() => {
                    markedRead.current = { id: n.id, index };
                  }}
                />
              ))}
            </Group>
          ) : null}

          {read.length > 0 ? (
            <Group label={t('notifications.groupEarlier')} count={read.length}>
              {read.map((n) => (
                <NotificationItem key={n.id} notification={n} />
              ))}
            </Group>
          ) : null}
        </Surface>
      )}

      {older ? (
        <div className="flex flex-col items-center gap-sm">
          {older.error ? <FriendlyApiErrorMessage error={older.error} /> : null}
          {/* aria-disabled, not disabled: a focused button that becomes disabled drops focus. */}
          <Button
            variant="outline"
            className="aria-disabled:opacity-60"
            aria-disabled={olderInactive}
            onFocus={() => {
              olderFocused.current = true;
            }}
            onBlur={(event) => {
              // Still the active element when the whole window lost the focus.
              olderFocused.current = document.activeElement === event.currentTarget;
            }}
            onClick={() => void loadOlder()}
          >
            {t(older.loading ? 'notifications.loadingOlder' : 'notifications.loadOlder')}
          </Button>
        </div>
      ) : null}

      <p
        ref={footerRef}
        tabIndex={-1}
        role="status"
        className="m-0 px-xs text-label-sm text-on-surface-variant/80 outline-none"
      >
        {t('notifications.loaded', { count: notifications.length })}
      </p>
    </div>
  );
}

function Group({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <section>
      <div className="mb-sm flex items-center gap-sm">
        <p className="m-0 text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">
          {label}
        </p>
        <span className="h-px flex-1 bg-outline-variant/30" aria-hidden />
        <span className="text-label-sm text-on-surface-variant">{count}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-xs p-0">{children}</ul>
    </section>
  );
}

function NotificationItem({
  notification,
  onMarkedRead,
}: {
  notification: AppNotification;
  /** It was marked as read here; the row is about to move. */
  onMarkedRead?: () => void;
}) {
  const { notificationsApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const roles = useAuthStore((s) => s.roles);
  const unread = isUnreadNotification(notification);
  const onPage = useOnPage();

  // `quiet`: marked while following the row to its page, where a toast would only distract.
  const markRead = useAccountMutation<AppNotification, boolean>(notificationsKeys.all, {
    mutationFn: () => notificationsApi.markRead(notification.id),
    onSuccess: (updated, quiet) => {
      onMarkedRead?.();
      queryClient.setQueryData<NotificationPages>(
        notificationsKeys.all,
        (current) => current && { ...current, pages: replaceNotification(current.pages, updated) },
      );
      // The badge's count comes from the server, which now counts one fewer.
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.unreadCount() });
      if (!quiet) showSuccess(t('notifications.markReadSuccess'));
    },
    onError: (_error, quiet) => {
      if (!quiet && !onPage.current) showError(t('notifications.markReadError'));
    },
  });

  const smartReturnAction = smartReturnNotificationAction(notification, navigate, roles, t);
  const decisionAction = decisionNotificationAction(notification, navigate, t);
  // A decision that names its case already leads there, to its appeal: one way to it is enough.
  const followUpAction = decisionAction
    ? null
    : followUpNotificationAction(
        notification,
        (to) => {
          if (unread) markRead.mutate(true);
          navigate(to);
        },
        roles,
        t,
      );
  const action = smartReturnAction || decisionAction || followUpAction || unread ? (
    <div className="flex flex-wrap gap-sm">
      {smartReturnAction}
      {decisionAction}
      {followUpAction}
      {unread ? (
        <MarkReadButton onClick={() => markRead.mutate(false)} pending={markRead.isPending} />
      ) : null}
    </div>
  ) : null;

  return (
    <NotificationItemCard
      notification={notification}
      action={action}
      error={
        markRead.isError ? (
          <FriendlyApiErrorMessage error={markRead.error} fallback={t('notifications.markReadError')} />
        ) : null
      }
    />
  );
}

/** A moderation case id, as the notification metadata carries it (#667). */
const CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A decision about the user opens "My reports" on that case, where its appeal starts. */
function decisionNotificationAction(
  notification: AppNotification,
  navigate: (to: string) => void,
  t: (key: string) => string,
): ReactNode {
  const caseId = notification.metadata?.caseId;
  if (!caseId || !CASE_ID.test(caseId)) {
    return null;
  }
  return (
    <Button
      variant="outline"
      onClick={() =>
        navigate(`${buildRoutePath(ROUTE_IDS.REPORTS)}?caseId=${encodeURIComponent(caseId)}`)
      }
    >
      <Icon name="balance" className="text-[1.125rem] leading-none" />
      {t('notifications.viewDecision')}
    </Button>
  );
}

interface FollowUp {
  type: 'SYSTEM' | 'WARNING';
  /** Where it leads when the server names no page. */
  fallback: string;
  /** The server names another page, the one that installed phones know: this one leads to `fallback` all the same. */
  ownPage?: true;
  icon: string;
  labelKey: string;
}

/**
 * Rows that lead somewhere else: a share that was published or was not, a claim of the user's spot
 * taken back, a decision and its appeal, lost points, a session to confirm.
 */
const FOLLOW_UPS: Readonly<Record<string, FollowUp>> = {
  spotPublished: { type: 'SYSTEM', fallback: '/my-spots', icon: 'local_parking', labelKey: 'mySpots.openSpot' },
  spotRejected: { type: 'SYSTEM', fallback: '/my-spots', icon: 'local_parking', labelKey: 'notifications.openMySpots' },
  spotRejectedPenalty: {
    type: 'WARNING',
    fallback: '/my-spots',
    icon: 'local_parking',
    labelKey: 'notifications.openMySpots',
  },
  spotReviewFailed: {
    type: 'SYSTEM',
    fallback: '/my-spots',
    icon: 'local_parking',
    labelKey: 'notifications.openMySpots',
  },
  spotClaimUndone: { type: 'SYSTEM', fallback: '/my-spots', icon: 'local_parking', labelKey: 'mySpots.openSpot' },
  moderationPenalty: { type: 'WARNING', fallback: '/reports', icon: 'balance', labelKey: 'notifications.viewDecision' },
  pointsDeducted: {
    type: 'WARNING',
    fallback: '/gamification',
    ownPage: true,
    icon: 'history',
    labelKey: 'onDemand:notifications.openPointHistory',
  },
  appealAccepted: { type: 'SYSTEM', fallback: '/reports', icon: 'balance', labelKey: 'notifications.viewDecision' },
  appealAcceptedNotRestored: {
    type: 'SYSTEM',
    fallback: '/reports',
    icon: 'balance',
    labelKey: 'notifications.viewDecision',
  },
  parkingSessionReminder1: { type: 'SYSTEM', fallback: '/map', icon: 'map', labelKey: 'notifications.openMap' },
  parkingSessionReminder2: { type: 'SYSTEM', fallback: '/map', icon: 'map', labelKey: 'notifications.openMap' },
};

function followUpNotificationAction(
  notification: AppNotification,
  navigate: (to: string) => void,
  roles: string[],
  t: (key: string) => string,
): ReactNode {
  const followUp = FOLLOW_UPS[notification.metadata?.messageKey ?? ''];
  if (!followUp || notification.type !== followUp.type) return null;
  const target = resolveNotificationNavigation(
    (followUp.ownPage ? null : notification.metadata?.deeplink) ?? followUp.fallback,
    notification.type,
    roles,
  );
  return (
    <Button variant="outline" onClick={() => navigate(target)}>
      <Icon name={followUp.icon} className="text-[1.125rem] leading-none" />
      {t(followUp.labelKey)}
    </Button>
  );
}

function smartReturnNotificationAction(
  notification: AppNotification,
  navigate: (to: string) => void,
  roles: string[],
  t: (key: string) => string,
): ReactNode {
  if (notification.type === 'SMART_RETURN_PROMPT') {
    return (
      <button
        type="button"
        onClick={() => navigate(resolveNotificationNavigation(notification.metadata?.deeplink, notification.type, roles))}
        className="inline-flex min-h-11 w-full items-center justify-center gap-xs rounded-full bg-primary px-lg py-sm text-label-md font-semibold text-on-primary transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:w-auto"
      >
        <Icon name="directions_car" className="text-[1.125rem] leading-none" />
        {t('notifications.setTodaysReturn')}
      </button>
    );
  }
  if (notification.type === 'SMART_RETURN_AVAILABLE') {
    return (
      <button
        type="button"
        onClick={() => navigate(resolveNotificationNavigation(notification.metadata?.deeplink, notification.type, roles))}
        className="inline-flex min-h-11 w-full items-center justify-center gap-xs rounded-full bg-primary px-lg py-sm text-label-md font-semibold text-on-primary transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:w-auto"
      >
        <Icon name="map" className="text-[1.125rem] leading-none" />
        {t('notifications.openMap')}
      </button>
    );
  }
  return null;
}
