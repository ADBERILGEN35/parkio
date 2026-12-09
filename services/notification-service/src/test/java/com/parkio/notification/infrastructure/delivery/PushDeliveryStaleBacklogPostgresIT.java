package com.parkio.notification.infrastructure.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationDeliveryAttempt;
import com.parkio.notification.domain.NotificationType;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Delivery switched on after a long pause, on PostgreSQL with the Flyway schema: a backlog of stale attempts, far
 * larger than a batch, is expired in one statement at the start of the tick, so a push queued just now is sent in
 * that same tick instead of waiting behind the backlog until it is stale itself.
 */
@Tag("integration")
@SpringBootTest(properties = {
        "parkio.notification.delivery.push.enabled=true",
        "parkio.notification.delivery.push.provider=noop",
        "parkio.notification.delivery.push.batch-size=5",
        "parkio.notification.delivery.push.max-age=60m"})
@Import(PushDeliveryStalledExpoPostgresIT.TicksOnDemand.class)
@Testcontainers(disabledWithoutDocker = true)
class PushDeliveryStaleBacklogPostgresIT {

    private static final int BACKLOG = 300;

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

    @Autowired private PushDeliveryWorker worker;
    @Autowired private DeviceTokenRepository deviceTokens;
    @Autowired private NotificationRepository notifications;
    @Autowired private NotificationDeliveryAttemptRepository attempts;
    @Autowired private MeterRegistry meterRegistry;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void aFreshPushIsSentInTheSameTickThatExpiresALargeStaleBacklog() {
        Instant now = Instant.now();
        UUID user = UUID.randomUUID();
        DeviceToken token = deviceTokens.save(DeviceToken.register(
                user, "ExponentPushToken[synthetic-" + UUID.randomUUID() + "]", DevicePlatform.IOS, now));
        Notification old = notifications.save(Notification.create(
                user, NotificationType.LEVEL_UP, NotificationChannel.PUSH, "Title", "Body", now));
        Timestamp queued = Timestamp.from(now.minus(Duration.ofHours(2)));
        jdbc.update("""
                INSERT INTO notification_delivery_attempts (id, notification_id, user_id, channel, device_token_id,
                    status, attempt_count, next_attempt_at, created_at, updated_at, version)
                SELECT gen_random_uuid(), ?, ?, 'PUSH', ?, 'PENDING', 0, ?, ?, ?, 0 FROM generate_series(1, ?)""",
                old.id(), user, token.id(), queued, queued, queued, BACKLOG);
        Notification fresh = notifications.save(Notification.create(
                user, NotificationType.LEVEL_UP, NotificationChannel.PUSH, "Title", "Body", now));
        UUID freshAttempt = attempts.save(NotificationDeliveryAttempt.pending(
                fresh.id(), user, NotificationChannel.PUSH, token.id(), now)).id();
        double expiredBefore = meterRegistry.counter("parkio.notification.delivery.worker.expired.count").count();

        worker.tick();

        assertThat(jdbc.queryForObject("SELECT status FROM notification_delivery_attempts WHERE id = ?",
                String.class, freshAttempt)).isEqualTo("SENT");
        List<Map<String, Object>> backlog = jdbc.queryForList("""
                SELECT status, failure_reason, count(*) AS n FROM notification_delivery_attempts
                WHERE notification_id = ? GROUP BY status, failure_reason""", old.id());
        assertThat(backlog).singleElement().satisfies(row -> {
            assertThat(row.get("status")).isEqualTo("SKIPPED");
            assertThat(row.get("failure_reason")).isEqualTo(PushDeliveryWorker.REASON_EXPIRED);
            assertThat(((Number) row.get("n")).intValue()).isEqualTo(BACKLOG);
        });
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.expired.count").count()
                - expiredBefore).isEqualTo(BACKLOG);
        // The sent and skipped gauges read these rows through their one grouped count on PostgreSQL.
        assertThat(meterRegistry.get("parkio.notification.delivery.skipped.count").gauge().value())
                .isGreaterThanOrEqualTo(BACKLOG);
        assertThat(meterRegistry.get("parkio.notification.delivery.sent.count").gauge().value())
                .isGreaterThanOrEqualTo(1);
    }
}
