package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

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
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.transaction.annotation.Transactional;

/**
 * What "mark all read" changes, against the generated H2 schema: the user's unread notifications become READ with
 * the read time and one more version, and nothing else changes. The PostgreSQL schema and plan are covered by
 * {@code NotificationReadAllPostgresIT}.
 */
@SpringBootTest
@Transactional
class NotificationReadAllRepositoryTest {

    private static final Instant NEWEST = Instant.parse("2026-11-30T09:00:00Z");
    private static final Instant MARKED_AT = Instant.parse("2026-11-30T10:00:00Z");

    @Autowired
    private NotificationRepository notifications;

    private long storedSoFar;

    @Test
    void marksTheUsersUnreadNotificationsAndLeavesEveryOtherRowAsItWas() {
        UUID user = UUID.randomUUID();
        Notification pending = store(user, NotificationStatus.PENDING);
        Notification sent = store(user, NotificationStatus.SENT);
        Notification failed = store(user, NotificationStatus.FAILED);
        Notification alreadyRead = store(user, NotificationStatus.READ);
        Notification otherUsers = store(UUID.randomUUID(), NotificationStatus.SENT);

        assertThat(notifications.markAllReadByUserId(user, MARKED_AT)).isEqualTo(3);

        for (Notification before : new Notification[] {pending, sent, failed}) {
            Notification after = reload(before);
            assertThat(after.status()).isEqualTo(NotificationStatus.READ);
            assertThat(after.readAt()).isEqualTo(MARKED_AT);
            assertThat(after.version()).isEqualTo(before.version() + 1);
        }
        assertUnchanged(alreadyRead);
        assertUnchanged(otherUsers);
        assertThat(notifications.countUnreadByUserId(user)).isZero();
    }

    @Test
    void marksAllOfThemNotOnlyTheMostRecentFifty() {
        UUID user = UUID.randomUUID();
        for (int index = 0; index < 120; index++) {
            store(user, NotificationStatus.SENT);
        }

        assertThat(notifications.markAllReadByUserId(user, MARKED_AT)).isEqualTo(120);
        assertThat(notifications.countUnreadByUserId(user)).isZero();
    }

    @Test
    void aSecondCallMarksNothingAndChangesNothing() {
        UUID user = UUID.randomUUID();
        Notification sent = store(user, NotificationStatus.SENT);
        notifications.markAllReadByUserId(user, MARKED_AT);
        Notification marked = reload(sent);

        assertThat(notifications.markAllReadByUserId(user, MARKED_AT.plusSeconds(60))).isZero();
        assertUnchanged(marked);
    }

    /** The version moves, so a single mark-read that loaded the row before cannot write over it unseen. */
    @Test
    void aMarkReadThatLoadedTheRowBeforeIsRefusedAsStale() {
        UUID user = UUID.randomUUID();
        Notification loadedBefore = reload(store(user, NotificationStatus.SENT));

        notifications.markAllReadByUserId(user, MARKED_AT);
        loadedBefore.markRead(MARKED_AT.plusSeconds(60));

        assertThatThrownBy(() -> notifications.save(loadedBefore))
                .isInstanceOf(OptimisticLockingFailureException.class);
    }

    private Notification store(UUID userId, NotificationStatus status) {
        Instant createdAt = NEWEST.minusSeconds(60L * (storedSoFar++));
        return notifications.save(new Notification(UUID.randomUUID(), userId, NotificationType.SYSTEM,
                NotificationChannel.IN_APP, "Parkio", "Parkio", status, createdAt,
                status == NotificationStatus.READ ? createdAt.plusSeconds(30) : null, null));
    }

    private Notification reload(Notification notification) {
        return notifications.findById(notification.id()).orElseThrow();
    }

    private void assertUnchanged(Notification before) {
        Notification after = reload(before);
        assertThat(after.status()).isEqualTo(before.status());
        assertThat(after.readAt()).isEqualTo(before.readAt());
        assertThat(after.version()).isEqualTo(before.version());
    }
}
