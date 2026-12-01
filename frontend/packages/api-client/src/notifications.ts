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

export function createNotificationsApi(client: AxiosInstance) {
  return {
    /** Most recent notifications (backend caps the list at 50 — no pagination params). */
    getMyNotifications(options?: RequestOptions): Promise<AppNotification[]> {
      return client
        .get<AppNotification[]>('/notifications/me', { signal: options?.signal })
        .then((r) => r.data);
    },

    /**
     * How many of the caller's notifications are unread, counted by the backend with no cap, unlike
     * the 50 that `getMyNotifications` returns. A body that is not a whole count rejects with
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
     * Marks every unread notification of the caller read in one request, including those older than the 50
     * that `getMyNotifications` returns, so the unread count reaches zero. Idempotent on the backend.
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
