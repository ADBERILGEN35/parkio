package com.parkio.notification.application.port;

import com.parkio.notification.domain.Notification;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link Notification}. */
public interface NotificationRepository {

    Notification save(Notification notification);

    Optional<Notification> findById(UUID id);

    List<Notification> findRecentByUserId(UUID userId, int limit);

    /** How many of the user's notifications are unread (any status but READ), all of them, not only recent ones. */
    long countUnreadByUserId(UUID userId);

    /**
     * Marks every unread notification of the user READ at {@code readAt}, all of them, not only recent ones.
     * Returns how many it marked; notifications already READ are left as they are.
     */
    int markAllReadByUserId(UUID userId, Instant readAt);
}
