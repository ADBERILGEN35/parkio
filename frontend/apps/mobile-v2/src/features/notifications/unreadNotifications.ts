import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationsKeys } from '@/data/keys';
import {
  NOTIFICATIONS_REFRESH_MS,
  unreadNotificationCountQueryOptions,
} from '@/data/query-options/notifications';
import { addNotificationReceivedListener, setAppIconBadgeCount } from '@/services/pushNotifications';
import { useAuthStore, type AuthStatus } from '@/state/authStore';

/**
 * The signed-in user's unread notification count (#686). notification-service counts all of them
 * (`GET /notifications/me/unread-count`); the notifications list holds only the pages loaded so far.
 * It is fetched again each time the app comes back to the foreground, even within the default
 * 15-second stale time, and after a mark-as-read or "mark all read".
 * `withList`: the notifications screen shows the list, so the count is fetched with it, when the
 * screen opens and every minute while it is open.
 * `undefined` until it loads, and while no one is signed in.
 */
export function useUnreadNotificationCount({ withList = false }: { withList?: boolean } = {}):
  | number
  | undefined {
  const signedIn = useAuthStore((s) => s.status === 'authenticated');
  const unread = useQuery({
    ...unreadNotificationCountQueryOptions(),
    select: (response) => response.count,
    enabled: signedIn,
    refetchOnWindowFocus: 'always',
    ...(withList ? { refetchOnMount: 'always' as const, refetchInterval: NOTIFICATIONS_REFRESH_MS } : {}),
  });
  return signedIn ? unread.data : undefined;
}

/**
 * Keeps the app icon badge on the unread count where the platform shows one (#686), and fetches
 * the count, and the list if it is shown, again when a notification arrives while the app is open.
 * The badge is cleared when no one is signed in or the account is suspended; while the session
 * restores it is left as is.
 */
export function useAppIconUnreadBadge(authStatus: AuthStatus): void {
  const queryClient = useQueryClient();
  const count = useUnreadNotificationCount();
  const signedIn = authStatus === 'authenticated';

  useEffect(() => {
    if (authStatus === 'anonymous' || authStatus === 'suspended') {
      void setAppIconBadgeCount(0);
    } else if (signedIn && count !== undefined) {
      void setAppIconBadgeCount(count);
    }
  }, [authStatus, count, signedIn]);

  useEffect(() => {
    if (!signedIn) return undefined;
    return addNotificationReceivedListener(() => {
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
    });
  }, [queryClient, signedIn]);
}
