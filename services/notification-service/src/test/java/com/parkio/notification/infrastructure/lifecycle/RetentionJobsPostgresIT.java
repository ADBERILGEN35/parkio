package com.parkio.notification.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * D-P1 (NOTIF-07) on PostgreSQL, against the Flyway schema: notifications go 90 days after they were created with
 * their delivery attempts, finished attempts 30 days after; dry run only counts; each run is batch-limited and the
 * next one continues; a notice that names a case stays while its appeal may be open; a queued attempt stays.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionJobsPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static DriverManagerDataSource dataSource;
    private static JdbcTemplate jdbc;

    private SimpleMeterRegistry meters;

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<BatchedRetentionJob> jobs = new ArrayList<>();

    @BeforeAll
    static void migrate() {
        dataSource = new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void empty() {
        jdbc.execute("TRUNCATE notification_delivery_attempts, notifications, held_decision_facts");
        meters = new SimpleMeterRegistry();
    }

    @Test
    void aDryRunCountsWhatARunWouldRemoveAndRemovesNothing() {
        notice(daysAgo(100), "{}");
        notice(daysAgo(91), "{}");
        notice(daysAgo(89), "{}");
        attempt(null, "SENT", daysAgo(40));
        attempt(null, "FAILED", daysAgo(31));
        attempt(null, "PENDING", daysAgo(40));
        attempt(null, "SENT", daysAgo(29));

        NotificationRetentionJob notifications = notificationJob(true, true, Duration.ofDays(90), 500);
        DeliveryAttemptRetentionJob attempts = attemptJob(true, true, Duration.ofDays(30), 500);

        assertThat(notifications.runIfEnabled()).isEqualTo(2);
        assertThat(attempts.runIfEnabled()).isEqualTo(2);
        assertThat(meters.get(NotificationRetentionJob.GAUGE).gauge().value()).isEqualTo(2.0);
        assertThat(meters.get(DeliveryAttemptRetentionJob.GAUGE).gauge().value()).isEqualTo(2.0);
        assertThat(rows("notifications")).isEqualTo(3);
        assertThat(rows("notification_delivery_attempts")).isEqualTo(4);
    }

    @Test
    void aRunRemovesOldNotificationsWithTheirAttemptsAndTheNextRunContinues() {
        for (int i = 0; i < 5; i++) {
            attempt(notice(daysAgo(120 - i), "{}"), "SENT", daysAgo(120 - i));
        }
        UUID young = notice(daysAgo(10), "{}");
        attempt(young, "SENT", daysAgo(10));
        NotificationRetentionJob job = notificationJob(true, false, Duration.ofDays(90), 2);

        assertThat(job.runIfEnabled()).as("two batches of two per run").isEqualTo(4);
        assertThat(rows("notifications")).isEqualTo(2);
        assertThat(job.runIfEnabled()).isEqualTo(1);
        assertThat(job.runIfEnabled()).isZero();

        assertThat(jdbc.queryForList("SELECT id FROM notifications", UUID.class)).containsExactly(young);
        assertThat(jdbc.queryForList("SELECT notification_id FROM notification_delivery_attempts", UUID.class))
                .containsExactly(young);
    }

    /** A notice naming a case is the user's way to its decision and appeal: it outlives a shorter retention. */
    @Test
    void aNoticeThatNamesACaseStaysWhileItsAppealMayBeOpen() {
        UUID caseNotice = notice(daysAgo(50), "{\"messageKey\":\"accountSuspended\",\"caseId\":\"" + UUID.randomUUID() + "\"}");
        notice(daysAgo(50), "{\"messageKey\":\"spotPublished\"}");
        notice(daysAgo(70), "{\"messageKey\":\"moderationPenalty\",\"caseId\":\"" + UUID.randomUUID() + "\"}");

        assertThat(notificationJob(true, true, Duration.ofDays(40), 500, Duration.ofDays(60)).runIfEnabled())
                .isEqualTo(2);
        assertThat(notificationJob(true, false, Duration.ofDays(40), 500, Duration.ofDays(60)).runIfEnabled())
                .isEqualTo(2);

        assertThat(jdbc.queryForList("SELECT id FROM notifications", UUID.class)).containsExactly(caseNotice);
    }

    /**
     * Review of #987: the account's status is told once per change, against the user's newest account-status notice
     * (D-B8). That notice stays, whatever its age: a restore notice going before the older suspension notice that
     * names its case would leave the suspension as the newest, and the next suspension would not be told. Older
     * status notices go as any other.
     */
    @Test
    void theUsersNewestAccountStatusNoticeStays() {
        UUID user = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        notice(user, daysAgo(120), "{\"messageKey\":\"accountSuspended\"}");
        UUID suspension = notice(user, daysAgo(50),
                "{\"messageKey\":\"accountSuspended\",\"caseId\":\"" + UUID.randomUUID() + "\"}");
        UUID restore = notice(user, daysAgo(45), "{\"messageKey\":\"accountRestored\"}");
        notice(user, daysAgo(100), "{\"messageKey\":\"spotPublished\"}");
        notice(other, daysAgo(110), "{\"messageKey\":\"accountSuspended\"}");
        UUID appealRestored = notice(other, daysAgo(100),
                "{\"messageKey\":\"appealAccepted\",\"accountRestored\":\"true\"}");

        assertThat(notificationJob(true, true, Duration.ofDays(40), 500, Duration.ofDays(60)).runIfEnabled())
                .isEqualTo(3);
        assertThat(notificationJob(true, false, Duration.ofDays(40), 500, Duration.ofDays(60)).runIfEnabled())
                .isEqualTo(3);

        assertThat(jdbc.queryForList("SELECT id FROM notifications", UUID.class))
                .containsExactlyInAnyOrder(suspension, restore, appealRestored);
    }

    /**
     * D-B8: a replayed event of a decision finds the decision's notice by its id and adds nothing, also after its
     * inbox row went (30 days). The topics give an event back for up to 37 days (30 days and a 7-day segment roll),
     * so a notice younger than 38 days is never removed: a shorter retention removes nothing and reports as a dry
     * run would, and the notice a replay could still look for stays.
     */
    @Test
    void aRetentionShorterThanTheRedeliveryWindowRemovesNothing() {
        UUID old = notice(daysAgo(100), "{\"messageKey\":\"spotRejected\"}");
        notice(daysAgo(37), "{\"messageKey\":\"spotRejected\"}");

        assertThat(notificationJob(true, false, Duration.ofDays(30), 500).runIfEnabled())
                .as("counted as a dry run").isEqualTo(2);
        assertThat(meters.get(NotificationRetentionJob.GAUGE).gauge().value()).isEqualTo(2.0);
        assertThat(rows("notifications")).isEqualTo(2);

        assertThat(notificationJob(true, false, Duration.ofDays(38), 500).runIfEnabled()).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT id FROM notifications", UUID.class)).doesNotContain(old).hasSize(1);
    }

    /**
     * Review of #987: an attempt is sent up to the max-age (60 minutes) after it was created, and its receipt is read
     * up to a day after the send (NOTIF-05). A delivery-attempt retention under two days removes nothing and reports
     * as a dry run would, so no attempt goes before its receipt could be read.
     */
    @Test
    void anAttemptRetentionShorterThanTheReceiptWindowRemovesNothing() {
        attempt(null, "SENT", daysAgo(40));
        attempt(null, "SENT", NOW.minus(Duration.ofHours(20)));

        assertThat(attemptJob(true, false, Duration.ofHours(1), 500).runIfEnabled())
                .as("counted as a dry run").isEqualTo(2);
        assertThat(rows("notification_delivery_attempts")).isEqualTo(2);

        assertThat(attemptJob(true, false, Duration.ofDays(2), 500).runIfEnabled()).isEqualTo(1);
        assertThat(rows("notification_delivery_attempts")).isEqualTo(1);
    }

    /**
     * C16 (V22): facts held for a decision whose notice never came, such as the claimer's points taken back, go with
     * the notification retention and count with the notifications.
     */
    @Test
    void factsHeldForANoticeThatNeverCameGoWithTheNotificationRetention() {
        held(daysAgo(100));
        UUID young = held(daysAgo(10));
        notice(daysAgo(100), "{}");

        assertThat(notificationJob(true, true, Duration.ofDays(90), 500).runIfEnabled()).isEqualTo(2);
        assertThat(rows("held_decision_facts")).isEqualTo(2);
        assertThat(notificationJob(true, false, Duration.ofDays(90), 500).runIfEnabled()).isEqualTo(2);

        assertThat(jdbc.queryForList("SELECT id FROM held_decision_facts", UUID.class)).containsExactly(young);
        assertThat(rows("notifications")).isZero();
    }

    @Test
    void finishedAttemptsGoAndQueuedOnesStay() {
        attempt(null, "SENT", daysAgo(40));
        attempt(null, "FAILED", daysAgo(40));
        attempt(null, "SKIPPED", daysAgo(40));
        UUID queued = attempt(null, "PENDING", daysAgo(40));
        UUID recent = attempt(null, "SENT", daysAgo(10));

        assertThat(attemptJob(true, false, Duration.ofDays(30), 2).runIfEnabled()).isEqualTo(3);

        assertThat(jdbc.queryForList("SELECT id FROM notification_delivery_attempts", UUID.class))
                .containsExactlyInAnyOrder(queued, recent);
    }

    @Test
    void aSwitchedOffJobNeitherCountsNorRemoves() {
        notice(daysAgo(100), "{}");
        attempt(null, "SENT", daysAgo(40));

        assertThat(notificationJob(false, false, Duration.ofDays(90), 500).runIfEnabled()).isZero();
        assertThat(attemptJob(false, true, Duration.ofDays(30), 500).runIfEnabled()).isZero();

        assertThat(meters.get(DeliveryAttemptRetentionJob.GAUGE).gauge().value()).isZero();
        assertThat(rows("notifications")).isEqualTo(1);
        assertThat(rows("notification_delivery_attempts")).isEqualTo(1);
    }

    /** V21: the batches find their rows by age through an index, not by reading the whole table. */
    @Test
    void theAgeIndexesExist() {
        assertThat(jdbc.queryForList("SELECT indexdef FROM pg_indexes WHERE indexname IN (?, ?) ORDER BY indexname",
                String.class, "idx_nda_created_at", "idx_notifications_created_at"))
                .containsExactly(
                        "CREATE INDEX idx_nda_created_at ON public.notification_delivery_attempts USING btree (created_at)",
                        "CREATE INDEX idx_notifications_created_at ON public.notifications USING btree (created_at)");
    }

    private NotificationRetentionJob notificationJob(boolean enabled, boolean dryRun, Duration retention, int batch) {
        return notificationJob(enabled, dryRun, retention, batch, Duration.ofDays(30));
    }

    private NotificationRetentionJob notificationJob(boolean enabled, boolean dryRun, Duration retention, int batch,
                                                     Duration appealWindow) {
        NotificationRetentionJob job = new NotificationRetentionJob(jdbc, new DataSourceTransactionManager(dataSource),
                Clock.fixed(NOW, ZoneOffset.UTC), meters, enabled, dryRun, retention, batch, 2, appealWindow);
        jobs.add(job);
        return job;
    }

    private DeliveryAttemptRetentionJob attemptJob(boolean enabled, boolean dryRun, Duration retention, int batch) {
        DeliveryAttemptRetentionJob job = new DeliveryAttemptRetentionJob(jdbc, new DataSourceTransactionManager(dataSource),
                Clock.fixed(NOW, ZoneOffset.UTC), meters, enabled, dryRun, retention, batch, 2);
        jobs.add(job);
        return job;
    }

    private static Instant daysAgo(int days) {
        return NOW.minus(Duration.ofDays(days));
    }

    private static UUID notice(Instant createdAt, String metadata) {
        return notice(UUID.randomUUID(), createdAt, metadata);
    }

    private static UUID notice(UUID user, Instant createdAt, String metadata) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at, metadata)
                VALUES (?, ?, 'SYSTEM', 'PUSH', 'Synthetic', 'Synthetic body', 'SENT', ?, ?)
                """, id, user, Timestamp.from(createdAt), metadata);
        return id;
    }

    private static UUID attempt(UUID notification, String status, Instant createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO notification_delivery_attempts (id, notification_id, user_id, channel, status, created_at)
                VALUES (?, ?, ?, 'PUSH', ?, ?)
                """, id, notification == null ? UUID.randomUUID() : notification, UUID.randomUUID(), status,
                Timestamp.from(createdAt));
        return id;
    }

    private static UUID held(Instant heldAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO held_decision_facts (id, decision_id, user_id, facts, held_at)
                VALUES (?, ?, ?, '{"points":"10"}', ?)
                """, id, UUID.randomUUID(), UUID.randomUUID(), Timestamp.from(heldAt));
        return id;
    }

    private static long rows(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }
}
