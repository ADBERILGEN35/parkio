/** What a notification is about — mirrors notification-service `NotificationType`. */
export const NOTIFICATION_TYPES = [
  'NEARBY_PARKING',
  'LEVEL_UP',
  'POINT_EARNED',
  'WARNING',
  'SYSTEM',
  'SMART_RETURN_PROMPT',
  'SMART_RETURN_AVAILABLE',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** How a notification is delivered — mirrors notification-service `NotificationChannel`. */
export const NOTIFICATION_CHANNELS = ['PUSH', 'EMAIL', 'IN_APP'] as const;

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** Delivery/read lifecycle — mirrors notification-service `NotificationStatus`. */
export const NOTIFICATION_STATUSES = ['PENDING', 'SENT', 'FAILED', 'READ'] as const;

export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/**
 * A notification as shown to its recipient — mirrors `NotificationResponse`.
 * `readAt` is null until the notification is marked read (status `READ`).
 */
export interface AppNotification {
  id: string;
  type: NotificationType;
  channel: NotificationChannel;
  title: string;
  body: string;
  metadata: Record<string, string>;
  status: NotificationStatus;
  createdAt: string;
  readAt: string | null;
}

/** Backend DTO name alias. */
export type NotificationResponse = AppNotification;

/** A notification counts as unread until the recipient marks it read. */
export function isUnreadNotification(notification: AppNotification): boolean {
  return notification.status !== 'READ';
}

/**
 * `GET /notifications/me/unread-count` — mirrors `UnreadCountResponse`. `count` is how many of the caller's
 * notifications are unread by the rule of {@link isUnreadNotification}, all of them: `GET /notifications/me`
 * returns only the 50 most recent.
 */
export interface UnreadNotificationCountResponse {
  count: number;
}

/**
 * `PATCH /notifications/me/read-all` — mirrors `MarkAllReadResponse`. `markedRead` is how many of the caller's
 * notifications it marked read, all the unread ones, not only the 50 that `GET /notifications/me` returns.
 */
export interface MarkAllNotificationsReadResponse {
  markedRead: number;
}

/** Push platforms accepted by `POST /notifications/device-token` — mirrors `DevicePlatform`. */
export const DEVICE_PLATFORMS = ['IOS', 'ANDROID', 'WEB'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export interface RegisterDeviceTokenRequest {
  token: string;
  platform: DevicePlatform;
}

/** A registered push device token — mirrors `DeviceTokenResponse`. */
export interface DeviceToken {
  id: string;
  platform: DevicePlatform;
  active: boolean;
  createdAt: string;
}
