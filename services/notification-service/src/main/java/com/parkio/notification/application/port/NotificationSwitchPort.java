package com.parkio.notification.application.port;

import java.util.UUID;

/**
 * The user's notifications switch ("Bildirimler"), which user-service owns as
 * {@code notificationsEnabled} and both apps write (#666). It is the one on/off source for
 * push: notification-service keeps no copy and reads it before every push it enqueues.
 *
 * <p>Implementations fail closed: when user-service cannot answer they report {@code false},
 * so no push goes out against the user's choice. The in-app notification is still created.
 */
public interface NotificationSwitchPort {

    boolean notificationsEnabled(UUID userId);
}
