package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.PointsEarnedEvent;
import com.parkio.notification.application.event.UserRestoredEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationStatus;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Events handled hours late, on PostgreSQL through the real mapping: the notice stands in the list, in its pages and
 * in the unread count at the time of its event, the notice of two events has the earlier time in either order, and
 * the account's status is told once per change by the time of the change and not by the order of arrival.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class LateEventNoticePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private NotificationApplicationService service;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void aLateNoticeStandsAtItsTimeInTheListItsPagesAndTheUnreadCount() {
        UUID owner = UUID.randomUUID();
        service.registerDeviceToken(
                new RegisterDeviceTokenCommand(owner, "ExponentPushToken[late-notice]", DevicePlatform.ANDROID));
        Instant now = databaseTime(Instant.now());
        ParkingSpotActivatedEvent today = published(owner, now.minusSeconds(30));
        ParkingSpotActivatedEvent older = published(owner, now.minus(Duration.ofHours(9)));
        ParkingSpotActivatedEvent late = published(owner, now.minus(Duration.ofHours(5)));

        service.handleParkingSpotActivated(older);
        service.handleParkingSpotActivated(today);
        service.handleParkingSpotActivated(late);

        assertThat(service.getMyNotifications(owner, null, 50)).extracting(Notification::createdAt)
                .containsExactly(today.occurredAt(), late.occurredAt(), older.occurredAt());
        Notification first = service.getMyNotifications(owner, null, 1).get(0);
        assertThat(service.getMyNotifications(owner, new NotificationCursor(first.createdAt(), first.id()), 1))
                .extracting(Notification::createdAt).containsExactly(late.occurredAt());
        assertThat(service.countMyUnread(owner)).isEqualTo(3);
        assertThat(jdbc.queryForList("SELECT notification_id FROM notification_delivery_attempts WHERE user_id = ?",
                UUID.class, owner)).as("pushed").containsExactly(first.id());
    }

    @Test
    void theNoticeOfAPublicationAndItsLateRewardHasTheTimeOfThePublicationInEitherOrder() {
        UUID publicationFirst = UUID.randomUUID();
        UUID rewardFirst = UUID.randomUUID();
        Instant now = databaseTime(Instant.now());
        ParkingSpotActivatedEvent a = published(publicationFirst, now.minus(Duration.ofHours(5)));
        ParkingSpotActivatedEvent b = published(rewardFirst, now.minus(Duration.ofHours(5)));

        service.handleParkingSpotActivated(a);
        service.handlePointsEarned(reward(publicationFirst, a, now));
        service.handlePointsEarned(reward(rewardFirst, b, now));
        UUID read = service.getMyNotifications(rewardFirst, null, 50).get(0).id();
        service.markRead(rewardFirst, read);
        service.handleParkingSpotActivated(b);

        assertThat(service.getMyNotifications(publicationFirst, null, 50)).singleElement().satisfies(notice -> {
            assertThat(notice.metadata()).containsEntry("messageKey", "spotPublished").containsEntry("points", "5");
            assertThat(notice.createdAt()).isEqualTo(a.occurredAt());
            assertThat(notice.status()).isEqualTo(NotificationStatus.SENT);
        });
        assertThat(service.getMyNotifications(rewardFirst, null, 50)).singleElement().satisfies(notice -> {
            assertThat(notice.metadata()).containsEntry("messageKey", "spotPublished").containsEntry("points", "5");
            assertThat(notice.createdAt()).isEqualTo(b.occurredAt());
            assertThat(notice.status()).as("it was read").isEqualTo(NotificationStatus.READ);
        });
    }

    /**
     * The restoration arrives first, the suspension it ended two hours later, then a new suspension. Each is told at
     * its time. An event that comes back after its inbox row expired finds its own notice, also when its time has
     * nanoseconds, which PostgreSQL rounds.
     */
    @Test
    void theAccountsStatusIsToldByTheTimeOfEachChangeAndAReplayAddsNothing() {
        UUID user = UUID.randomUUID();
        Instant now = databaseTime(Instant.now());
        UserSuspendedEvent first = suspended(user, now.minus(Duration.ofHours(3)).plusNanos(700));
        UserRestoredEvent restored = new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user,
                UUID.randomUUID(), now.minus(Duration.ofHours(1)).plusNanos(700), null);
        UserSuspendedEvent second = suspended(user, now.minusSeconds(60).plusNanos(700));

        service.handleUserRestored(restored);
        service.handleUserSuspended(first);
        assertThat(newestFirst(user)).containsExactly("accountRestored", "accountSuspended");
        service.handleUserSuspended(second);
        assertThat(newestFirst(user)).containsExactly("accountSuspended", "accountRestored", "accountSuspended");

        jdbc.update("DELETE FROM inbox_events");
        service.handleUserSuspended(first);
        service.handleUserRestored(restored);
        service.handleUserSuspended(second);
        assertThat(newestFirst(user)).containsExactly("accountSuspended", "accountRestored", "accountSuspended");

        // The image before gave a notice the time at which it handled the event, so an event finds its notice after
        // its own time.
        jdbc.update("UPDATE notifications SET created_at = created_at + INTERVAL '2 seconds' WHERE user_id = ?", user);
        jdbc.update("DELETE FROM inbox_events");
        service.handleUserSuspended(first);
        service.handleUserRestored(restored);
        service.handleUserSuspended(second);

        assertThat(newestFirst(user)).containsExactly("accountSuspended", "accountRestored", "accountSuspended");
    }

    /** PostgreSQL keeps microseconds. */
    private static Instant databaseTime(Instant instant) {
        return instant.truncatedTo(ChronoUnit.MICROS);
    }

    private static ParkingSpotActivatedEvent published(UUID owner, Instant at) {
        return new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, at);
    }

    private static PointsEarnedEvent reward(UUID owner, ParkingSpotActivatedEvent publication, Instant at) {
        return new PointsEarnedEvent(UUID.randomUUID(), owner, 5, "PARKING_UPLOAD", 5, publication.eventId(), at,
                null);
    }

    private static UserSuspendedEvent suspended(UUID user, Instant at) {
        return new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), at,
                UserSuspendedEvent.ORIGIN_ADMIN_PANEL);
    }

    private List<String> newestFirst(UUID user) {
        return service.getMyNotifications(user, null, 50).stream()
                .map(notice -> notice.metadata().get("messageKey"))
                .toList();
    }
}
