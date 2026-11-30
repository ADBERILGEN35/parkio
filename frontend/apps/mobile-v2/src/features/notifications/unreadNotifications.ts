import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isUnreadNotification, type AppNotification } from '@parkio/types';
import { notificationsKeys } from '@/data/keys';
import { myNotificationsQueryOptions } from '@/data/query-options/notifications';
import { addNotificationReceivedListener, setAppIconBadgeCount } from '@/services/pushNotifications';
import { useAuthStore, type AuthStatus } from '@/state/authStore';

function countUnread(notifications: AppNotification[]): number {
  return notifications.filter(isUnreadNotification).length;
}

/**
 * The signed-in user's unread notification count (#686). It reads the notifications screen's
 * query, so marking a notification read there updates the count at once. It is fetched again each
 * time the app comes back to the foreground, even within the default 15-second stale time.
 * `undefined` until it loads, and while no one is signed in.
 */
export function useUnreadNotificationCount(): number | undefined {
  const signedIn = useAuthStore((s) => s.status === 'authenticated');
  const unread = useQuery({
    ...myNotificationsQueryOptions(),
    select: countUnread,
    enabled: signedIn,
    refetchOnWindowFocus: 'always',
  });
  return signedIn ? unread.data : undefined;
}

/**
 * Keeps the app icon badge on the unread count where the platform shows one (#686), and fetches
 * the count again when a notification arrives while the app is open. The badge is cleared when
 * no one is signed in or the account is suspended; while the session restores it is left as is.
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
