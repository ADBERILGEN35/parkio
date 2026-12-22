import type { AxiosInstance } from 'axios';
import type {
  AppNotification,
  DevicePlatform,
  DeviceToken,
  MarkAllNotificationsReadResponse,
  UnreadNotificationCountResponse,
} from '@parkio/types';
import {
  markAllNotificationsReadResponseSchema,
  unreadNotificationCountResponseSchema,
} from '@parkio/validation';
import { ContractValidationError } from './errors';
import type { NotificationCursor } from './notification-pages';
import type { RequestOptions } from './request-options';

type ContractSchema<T> = {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: unknown };
};

function parseContract<T>(schema: ContractSchema<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ContractValidationError();
  }
  return parsed.data;
}

export type NotificationListOptions = RequestOptions & {
  /** How many to answer, up to the server's 100. */
  limit?: number;
  /** The last notification already held; the answer continues right after it. */
  before?: NotificationCursor;
};

export function createNotificationsApi(client: AxiosInstance) {
  return {
    /**
     * The caller's notifications, newest first: the 50 most recent, or the page `limit` and `before` ask for.
     * A server without paging ignores both and answers the 50 most recent.
     */
    getMyNotifications({ signal, limit, before }: NotificationListOptions = {}): Promise<AppNotification[]> {
      return client
        .get<AppNotification[]>('/notifications/me', {
          signal,
          params: { limit, before: before?.createdAt, beforeId: before?.id },
        })
        .then((r) => r.data);
    },

    /**
     * How many of the caller's notifications are unread, counted by the backend with no cap, unlike
     * the pages of `getMyNotifications`. A body that is not a whole count rejects with
     * `ContractValidationError`, so a badge never shows a number it did not get.
     */
    getMyUnreadCount(options?: RequestOptions): Promise<UnreadNotificationCountResponse> {
      return client
        .get<UnreadNotificationCountResponse>('/notifications/me/unread-count', {
          signal: options?.signal,
        })
        .then((r) => parseContract(unreadNotificationCountResponseSchema, r.data));
    },

    /** Idempotent on the backend — re-marking a read notification is a no-op. */
    markRead(notificationId: string): Promise<AppNotification> {
      return client
        .patch<AppNotification>(`/notifications/${notificationId}/read`)
        .then((r) => r.data);
    },

    /**
     * Marks every unread notification of the caller read in one request, including those older than any page
     * loaded so far, so the unread count reaches zero. Idempotent on the backend.
     */
    markAllRead(): Promise<MarkAllNotificationsReadResponse> {
      return client
        .patch<MarkAllNotificationsReadResponse>('/notifications/me/read-all')
        .then((r) => parseContract(markAllNotificationsReadResponseSchema, r.data));
    },

    /** Register this device's push token (`POST /notifications/device-token`). */
    registerDeviceToken(token: string, platform: DevicePlatform): Promise<DeviceToken> {
      return client
        .post<DeviceToken>('/notifications/device-token', { token, platform })
        .then((r) => r.data);
    },

    /** Deactivate a previously registered push token (e.g. on logout). */
    deactivateDeviceToken(tokenId: string): Promise<void> {
      return client.delete(`/notifications/device-token/${tokenId}`).then(() => undefined);
    },
  };
}

export type NotificationsApi = ReturnType<typeof createNotificationsApi>;
