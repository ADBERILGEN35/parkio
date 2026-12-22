import { useQuery } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { unreadNotificationCountQueryOptions } from '@/data/query-options/notifications';

/** Above this the pill reads "99+", as on mobile; screen readers still get the exact count. */
const MAX_SHOWN = 99;

/**
 * The caller's unread notification count, which notification-service counts in full
 * (`GET /notifications/me/unread-count`); the notifications list holds only the pages loaded so far.
 * `NotificationsPage` fetches it again when it opens and after a mark-as-read.
 */
export function UnreadBadge({ className }: { className?: string }) {
  const sdk = useParkioSdk();
  const unreadCount = useQuery(unreadNotificationCountQueryOptions(sdk));

  if (!unreadCount.isSuccess || unreadCount.data === 0) return null;

  const count = unreadCount.data;
  return (
    <span
      className={
        className ??
        'ml-xs rounded-full bg-primary px-1.5 py-px text-label-sm text-on-primary'
      }
    >
      {count > MAX_SHOWN ? (
        <>
          <span aria-hidden="true">{`${MAX_SHOWN}+`}</span>
          <span className="sr-only">{count}</span>
        </>
      ) : (
        count
      )}
    </span>
  );
}
