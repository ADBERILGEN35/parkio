package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.AppealSettings;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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
 * Owner decision D-P1 on the real schema, with synthetic data only: moderation's notes about a spot (its
 * recorded end, its owner) go 90 days after the spot was gone and its last case closed, and never while a case
 * about it or its photos waits, closed recently, or has an open appeal, nor while the spot is still visible.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotNotesRetentionPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final Duration RETENTION = Duration.ofDays(90);

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_spot_notes_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private SpotNotesRetentionJob scheduledJob;

    @Autowired
    private MeterRegistry meters;

    // Gone long enough ago, nothing holds them: their notes go.
    private final UUID expiredLongAgo = UUID.randomUUID();
    private final UUID reviewFailedLongAgo = UUID.randomUUID();
    private final UUID rejectedByStaffLongAgo = UUID.randomUUID();
    private final UUID endedWithOldClosedCaseAndAppeal = UUID.randomUUID();
    private final UUID endedLongAgoOwnerUnknown = UUID.randomUUID();
    // Still needed: their notes stay.
    private final UUID expiredRecently = UUID.randomUUID();
    private final UUID visible = UUID.randomUUID();
    private final UUID rejectedByStaffRecently = UUID.randomUUID();
    private final UUID endedWithWaitingCase = UUID.randomUUID();
    private final UUID endedWithRecentlyClosedCase = UUID.randomUUID();
    private final UUID endedWithOpenAppeal = UUID.randomUUID();
    private final UUID endedWithWaitingPhotoCase = UUID.randomUUID();
    private final UUID endedWithRecentlyExpiredCase = UUID.randomUUID();
    private final UUID approvedLongAgo = UUID.randomUUID();

    @BeforeEach
    void seed() {
        jdbc.execute("TRUNCATE appeals, user_reports, moderation_decisions, moderation_cases, spot_endings, "
                + "spot_owners, spot_review_failures, media_spot_links CASCADE");

        ended(expiredLongAgo, 100);
        owned(expiredLongAgo);
        reviewFailed(reviewFailedLongAgo, 200);
        owned(reviewFailedLongAgo);
        spotCase(rejectedByStaffLongAgo, "RESOLVED", "REJECT", 120);
        owned(rejectedByStaffLongAgo);
        ended(endedWithOldClosedCaseAndAppeal, 200);
        owned(endedWithOldClosedCaseAndAppeal);
        appeal(spotCase(endedWithOldClosedCaseAndAppeal, "RESOLVED", "REJECT", 180), "REJECTED");
        ended(endedLongAgoOwnerUnknown, 95);

        ended(expiredRecently, 30);
        owned(expiredRecently);
        owned(visible);
        spotCase(rejectedByStaffRecently, "RESOLVED", "REJECT", 10);
        owned(rejectedByStaffRecently);
        ended(endedWithWaitingCase, 100);
        owned(endedWithWaitingCase);
        spotCase(endedWithWaitingCase, "OPEN", null, null);
        ended(endedWithRecentlyClosedCase, 200);
        owned(endedWithRecentlyClosedCase);
        spotCase(endedWithRecentlyClosedCase, "REJECTED", "APPROVE", 50);
        ended(endedWithOpenAppeal, 200);
        owned(endedWithOpenAppeal);
        appeal(spotCase(endedWithOpenAppeal, "RESOLVED", "REJECT", 150), "OPEN");
        ended(endedWithWaitingPhotoCase, 200);
        owned(endedWithWaitingPhotoCase);
        UUID photo = UUID.randomUUID();
        jdbc.update("INSERT INTO media_spot_links (media_id, parking_spot_id, linked_at) VALUES (?, ?, ?)",
                photo, endedWithWaitingPhotoCase, daysAgo(210));
        caseAbout("MEDIA", photo, "IN_REVIEW", null, null);
        ended(endedWithRecentlyExpiredCase, 200);
        owned(endedWithRecentlyExpiredCase);
        // An EXPIRED case closed by an image that did not record when: its last update counts.
        UUID expiredCase = caseAbout("PARKING_SPOT", endedWithRecentlyExpiredCase, "EXPIRED", null, null);
        jdbc.update("UPDATE moderation_cases SET updated_at = ? WHERE id = ?", daysAgo(40), expiredCase);
        spotCase(approvedLongAgo, "REJECTED", "APPROVE", 200);
        owned(approvedLongAgo);
    }

    @Test
    void aDryRunCountsTheNotesItWouldDeleteAndDeletesNothing() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        Map<String, Long> before = noteCounts();

        long candidates = job(true, RETENTION, AppealSettings.DEFAULT_WINDOW, 2, registry).run();

        // The end and the owner of two spots, the owner of two more, the end of one.
        assertThat(candidates).isEqualTo(7);
        assertThat(registry.get(SpotNotesRetentionJob.DRY_RUN_CANDIDATES).gauge().value()).isEqualTo(7.0);
        assertThat(noteCounts()).isEqualTo(before);
    }

    @Test
    void aRunDeletesOnlyTheNotesNothingNeedsBatchByBatchAndTheNextRunFindsNothing() {
        long casesBefore = count("moderation_cases");
        long appealsBefore = count("appeals");
        long failuresBefore = count("spot_review_failures");
        long linksBefore = count("media_spot_links");
        SpotNotesRetentionJob job = job(false, RETENTION, AppealSettings.DEFAULT_WINDOW, 2, new SimpleMeterRegistry());

        assertThat(job.run()).isEqualTo(7);

        assertThat(spotsWithNotes()).containsExactlyInAnyOrder(expiredRecently, visible, rejectedByStaffRecently,
                endedWithWaitingCase, endedWithRecentlyClosedCase, endedWithOpenAppeal, endedWithWaitingPhotoCase,
                endedWithRecentlyExpiredCase, approvedLongAgo);
        // Only the notes go: cases, appeals, review failures and photo links stay.
        assertThat(count("moderation_cases")).isEqualTo(casesBefore);
        assertThat(count("appeals")).isEqualTo(appealsBefore);
        assertThat(count("spot_review_failures")).isEqualTo(failuresBefore);
        assertThat(count("media_spot_links")).isEqualTo(linksBefore);
        assertThat(job.run()).isZero();
    }

    @Test
    void oneBatchARunStopsAtItsLimitAndTheNextRunGoesOn() {
        SpotNotesRetentionJob job = new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC),
                new SimpleMeterRegistry(), AppealSettings.defaults(), true, false, RETENTION, 2, 1);

        long first = job.run();
        long total = first;
        for (int run = 0; run < 5; run++) {
            total += job.run();
        }

        assertThat(first).isBetween(1L, 4L);
        assertThat(total).isEqualTo(7);
    }

    @Test
    void aCaseClosedInsideTheAppealWindowKeepsTheNotesUnderAShorterRetention() {
        UUID appealable = UUID.randomUUID();
        UUID noCase = UUID.randomUUID();
        ended(appealable, 20);
        owned(appealable);
        spotCase(appealable, "RESOLVED", "REJECT", 20);
        ended(noCase, 20);
        owned(noCase);

        job(false, Duration.ofDays(7), Duration.ofDays(30), 1000, new SimpleMeterRegistry()).run();

        assertThat(spotsWithNotes()).contains(appealable).doesNotContain(noCase);
    }

    @Test
    void switchedOffItCountsAndDeletesNothing() {
        Map<String, Long> before = noteCounts();
        SpotNotesRetentionJob off = new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC),
                new SimpleMeterRegistry(), AppealSettings.defaults(), false, false, RETENTION, 1000, 50);

        assertThat(off.run()).isZero();
        assertThat(noteCounts()).isEqualTo(before);
    }

    /** The job the service schedules ships in dry run and reports through the service's registry. */
    @Test
    void theServicesJobShipsInDryRun() {
        Map<String, Long> before = noteCounts();

        scheduledJob.run();

        assertThat(noteCounts()).isEqualTo(before);
        assertThat(meters.find(SpotNotesRetentionJob.DRY_RUN_CANDIDATES).gauge()).isNotNull();
    }

    private SpotNotesRetentionJob job(boolean dryRun, Duration retention, Duration appealWindow, int batchSize,
                                      MeterRegistry registry) {
        return new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC), registry,
                new AppealSettings(appealWindow, true), true, dryRun, retention, batchSize, 50);
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(Duration.ofDays(days)));
    }

    private void ended(UUID spot, int daysAgo) {
        jdbc.update("INSERT INTO spot_endings (parking_spot_id, reason, ended_at, recorded_at) VALUES (?, 'EXPIRED', ?, ?)",
                spot, daysAgo(daysAgo), daysAgo(daysAgo));
    }

    private void owned(UUID spot) {
        jdbc.update("INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)",
                spot, UUID.randomUUID(), daysAgo(400));
    }

    private void reviewFailed(UUID spot, int daysAgo) {
        jdbc.update("INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at) "
                + "VALUES (?, 'AI_REJECTED', ?, ?)", spot, daysAgo(daysAgo), daysAgo(daysAgo));
    }

    private UUID spotCase(UUID spot, String status, String action, Integer resolvedDaysAgo) {
        return caseAbout("PARKING_SPOT", spot, status, action, resolvedDaysAgo);
    }

    private UUID caseAbout(String targetType, UUID target, String status, String action, Integer resolvedDaysAgo) {
        UUID id = UUID.randomUUID();
        Timestamp resolvedAt = resolvedDaysAgo == null ? null : daysAgo(resolvedDaysAgo);
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              resolution_action, opened_at, updated_at, resolved_at)
                VALUES (?, ?, ?, 'ILLEGAL_OR_RISKY', 'HIGH', ?, 1, ?, ?, ?, ?)
                """, id, targetType, target, status, action, daysAgo(300),
                resolvedAt != null ? resolvedAt : daysAgo(300), resolvedAt);
        return id;
    }

    private void appeal(UUID caseId, String status) {
        jdbc.update("INSERT INTO appeals (id, appeal_user_id, case_id, status, created_at) VALUES (?, ?, ?, ?, ?)",
                UUID.randomUUID(), UUID.randomUUID(), caseId, status, daysAgo(170));
    }

    private List<UUID> spotsWithNotes() {
        return jdbc.queryForList("SELECT parking_spot_id FROM spot_endings UNION SELECT parking_spot_id FROM spot_owners",
                UUID.class);
    }

    private Map<String, Long> noteCounts() {
        return Map.of("spot_endings", count("spot_endings"), "spot_owners", count("spot_owners"));
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }
}
