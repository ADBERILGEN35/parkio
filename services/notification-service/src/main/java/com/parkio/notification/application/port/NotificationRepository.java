package com.parkio.notification.application.port;

import com.parkio.notification.application.NotificationCursor;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link Notification}. */
public interface NotificationRepository {

    Notification save(Notification notification);

    Optional<Notification> findById(UUID id);

    /**
     * {@link #findById} that also locks the row until the transaction ends, so a read followed by
     * {@link #rewriteContent} is not interleaved with another transaction's.
     */
    Optional<Notification> findByIdForUpdate(UUID id);

    /** The user's newest notifications, newest first; those of one instant by id, so the order never changes. */
    List<Notification> findRecentByUserId(UUID userId, int limit);

    /** The user's notifications that come right after {@code before} in the order of {@link #findRecentByUserId}. */
    List<Notification> findByUserIdBefore(UUID userId, NotificationCursor before, int limit);

    /** How many of the user's notifications are unread (any status but READ), all of them, not only recent ones. */
    long countUnreadByUserId(UUID userId);

    /**
     * Marks every unread notification of the user READ at {@code readAt}, all of them, not only recent ones.
     * Returns how many it marked; notifications already READ are left as they are.
     */
    int markAllReadByUserId(UUID userId, Instant readAt);

    /**
     * Replaces what the user's notification says (type, title, body, metadata) and keeps its status and read time.
     * Its time ({@link Notification#createdAt}) becomes {@code happenedAt} when that is earlier, and stays otherwise.
     * Returns false when the user has no notification with that id.
     */
    boolean rewriteContent(UUID id, UUID userId, NotificationType type, String title, String body,
                           Map<String, String> metadata, Instant happenedAt);

    /**
     * The user's last notification about the account's status up to and including {@code at}: a suspension
     * ({@code accountSuspended}) or a restoration ({@code accountRestored}, or an appeal's notice that restored the
     * account, {@code accountRestored = true}).
     */
    Optional<Notification> findLastAccountStatusNoticeUntil(UUID userId, Instant at);

    /** The user's first notification about the account's status after {@code at}. */
    Optional<Notification> findFirstAccountStatusNoticeAfter(UUID userId, Instant at);
}
