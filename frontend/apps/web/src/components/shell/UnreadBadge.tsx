import { useQuery } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { notificationsKeys } from '@/data/keys';

/**
 * The caller's unread notification count, which notification-service counts in full
 * (`GET /notifications/me/unread-count`); the notifications list holds only the 50 most recent.
 * `NotificationsPage` fetches it again after a mark-as-read and with each list it loads.
 */
export function UnreadBadge({ className }: { className?: string }) {
  const { notificationsApi } = useParkioSdk();
  const unreadCount = useQuery({
    queryKey: notificationsKeys.unreadCount(),
    queryFn: notificationsApi.getMyUnreadCount,
    select: (response) => response.count,
  });

  if (!unreadCount.isSuccess || unreadCount.data === 0) return null;

  return (
    <span
      className={
        className ??
        'ml-xs rounded-full bg-primary px-1.5 py-px text-label-sm text-on-primary'
      }
    >
      {unreadCount.data}
    </span>
  );
}
