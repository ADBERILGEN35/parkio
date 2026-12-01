package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

/**
 * What the unread count counts, against the generated H2 schema: the user's notifications with any status but
 * READ, all of them. The PostgreSQL plan and V19's index are covered by {@code NotificationUnreadCountPostgresIT}.
 */
@SpringBootTest
@Transactional
class NotificationUnreadCountRepositoryTest {

    private static final Instant NEWEST = Instant.parse("2026-11-30T09:00:00Z");

    @Autowired
    private NotificationRepository notifications;

    private long storedSoFar;

    @Test
    void countsTheUsersNotificationsWithAnyStatusButRead() {
        UUID user = UUID.randomUUID();
        for (NotificationStatus status : NotificationStatus.values()) {
            store(user, status);
        }
        UUID otherUser = UUID.randomUUID();
        store(otherUser, NotificationStatus.SENT);
        store(otherUser, NotificationStatus.PENDING);

        assertThat(notifications.countUnreadByUserId(user)).isEqualTo(3);
        assertThat(notifications.countUnreadByUserId(otherUser)).isEqualTo(2);
    }

    @Test
    void countsAllOfThemNotOnlyTheMostRecentFifty() {
        UUID user = UUID.randomUUID();
        for (int index = 0; index < 75; index++) {
            store(user, NotificationStatus.SENT);
        }
        for (int index = 0; index < 5; index++) {
            store(user, NotificationStatus.READ);
        }

        assertThat(notifications.countUnreadByUserId(user)).isEqualTo(75);
        assertThat(notifications.findRecentByUserId(user, 50)).hasSize(50);
    }

    @Test
    void aNotificationMarkedReadLeavesTheCount() {
        UUID user = UUID.randomUUID();
        Notification first = store(user, NotificationStatus.SENT);
        store(user, NotificationStatus.SENT);

        Notification read = notifications.findById(first.id()).orElseThrow();
        read.markRead(NEWEST.plusSeconds(60));
        notifications.save(read);

        assertThat(notifications.countUnreadByUserId(user)).isEqualTo(1);
    }

    @Test
    void aUserWithoutNotificationsHasNone() {
        assertThat(notifications.countUnreadByUserId(UUID.randomUUID())).isZero();
    }

    private Notification store(UUID userId, NotificationStatus status) {
        Instant createdAt = NEWEST.minusSeconds(60L * (storedSoFar++));
        return notifications.save(new Notification(UUID.randomUUID(), userId, NotificationType.SYSTEM,
                NotificationChannel.IN_APP, "Parkio", "Parkio", status, createdAt,
                status == NotificationStatus.READ ? createdAt.plusSeconds(30) : null, null));
    }
}
