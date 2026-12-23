package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.AppealSettings;
import com.parkio.moderation.application.ReportIntake;
import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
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
 * Owner decision D-P1 on the real schema, with synthetic data only: moderation's note of a spot's owner goes 90
 * days after the spot was gone and its last case closed, and never while a case about it or its photos waits,
 * closed recently, or has an open appeal, nor while the spot can still be visible. A spot without a recorded end
 * counts as gone one margin after its owner was noted (a spot is visible for minutes). The recorded end of a spot
 * names no one and stays, so a spot that ended long ago is still refused as a report target (D-P6).
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotNotesRetentionPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final Duration RETENTION = Duration.ofDays(90);
    private static final Duration MARGIN = Duration.ofDays(1);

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

    @Autowired
    private ReportIntake reportIntake;

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<SpotNotesRetentionJob> jobs = new ArrayList<>();

    // Gone long enough ago, nothing holds them: their owner notes go.
    private final UUID expiredLongAgo = UUID.randomUUID();
    private final UUID reviewFailedLongAgo = UUID.randomUUID();
    private final UUID rejectedByStaffLongAgo = UUID.randomUUID();
    private final UUID endedWithOldClosedCaseAndAppeal = UUID.randomUUID();
    private final UUID approvedLongAgoWithoutARecordedEnd = UUID.randomUUID();
    // Only a recorded end, which stays like every recorded end.
    private final UUID endedLongAgoOwnerUnknown = UUID.randomUUID();
    // Still needed: their owner notes stay.
    private final UUID expiredRecently = UUID.randomUUID();
    private final UUID visible = UUID.randomUUID();
    private final UUID rejectedByStaffRecently = UUID.randomUUID();
    private final UUID endedWithWaitingCase = UUID.randomUUID();
    private final UUID endedWithRecentlyClosedCase = UUID.randomUUID();
    private final UUID endedWithOpenAppeal = UUID.randomUUID();
    private final UUID endedWithWaitingPhotoCase = UUID.randomUUID();
    private final UUID endedWithRecentlyExpiredCase = UUID.randomUUID();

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
        // Published (approved) long ago; its end came before ends were recorded.
        spotCase(approvedLongAgoWithoutARecordedEnd, "REJECTED", "APPROVE", 200);
        owned(approvedLongAgoWithoutARecordedEnd);
        ended(endedLongAgoOwnerUnknown, 95);

        ended(expiredRecently, 30);
        owned(expiredRecently);
        // Noted minutes ago, nothing recorded since: the spot can still be on the map.
        ownedSince(visible, Timestamp.from(NOW.minus(Duration.ofMinutes(10))));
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
    }

    @Test
    void aDryRunCountsTheNotesItWouldDeleteAndDeletesNothing() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        Map<String, Long> before = noteCounts();

        long candidates = job(true, RETENTION, AppealSettings.DEFAULT_WINDOW, 2, registry).run();

        // The owners of five spots; recorded ends are never deleted.
        assertThat(candidates).isEqualTo(5);
        assertThat(registry.get(SpotNotesRetentionJob.DRY_RUN_CANDIDATES).gauge().value()).isEqualTo(5.0);
        assertThat(noteCounts()).isEqualTo(before);
    }

    @Test
    void aRunDeletesOnlyTheNotesNothingNeedsBatchByBatchAndTheNextRunFindsNothing() {
        long casesBefore = count("moderation_cases");
        long appealsBefore = count("appeals");
        long failuresBefore = count("spot_review_failures");
        long linksBefore = count("media_spot_links");
        long endingsBefore = count("spot_endings");
        SpotNotesRetentionJob job = job(false, RETENTION, AppealSettings.DEFAULT_WINDOW, 2, new SimpleMeterRegistry());

        assertThat(job.run()).isEqualTo(5);

        assertThat(spotsWithOwnerNotes()).containsExactlyInAnyOrder(expiredRecently, visible, rejectedByStaffRecently,
                endedWithWaitingCase, endedWithRecentlyClosedCase, endedWithOpenAppeal, endedWithWaitingPhotoCase,
                endedWithRecentlyExpiredCase);
        // Only the owner notes go: recorded ends, cases, appeals, review failures and photo links stay.
        assertThat(count("spot_endings")).isEqualTo(endingsBefore);
        assertThat(count("moderation_cases")).isEqualTo(casesBefore);
        assertThat(count("appeals")).isEqualTo(appealsBefore);
        assertThat(count("spot_review_failures")).isEqualTo(failuresBefore);
        assertThat(count("media_spot_links")).isEqualTo(linksBefore);
        assertThat(job.run()).isZero();
    }

    @Test
    void oneBatchARunStopsAtItsLimitAndTheNextRunGoesOn() {
        SpotNotesRetentionJob job = new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC),
                new SimpleMeterRegistry(), AppealSettings.defaults(), true, false, RETENTION, MARGIN, 2, 1);

        long first = job.run();
        long total = first;
        for (int run = 0; run < 5; run++) {
            total += job.run();
        }

        assertThat(first).isEqualTo(2);
        assertThat(total).isEqualTo(5);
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

        assertThat(spotsWithOwnerNotes()).contains(appealable).doesNotContain(noCase);
    }

    /**
     * D-P6: a spot that ended long ago stays refused as a report target after a run deleted its owner note, because
     * its recorded end stays.
     */
    @Test
    void aSpotThatEndedLongAgoIsStillRefusedAfterARunDeletedItsOwnerNote() {
        job(false, RETENTION, AppealSettings.DEFAULT_WINDOW, 1000, new SimpleMeterRegistry()).run();

        assertThat(spotsWithOwnerNotes()).doesNotContain(expiredLongAgo);
        assertThatThrownBy(() -> reportIntake.file(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, expiredLongAgo, ModerationReason.ILLEGAL_OR_RISKY,
                "this spot was fake")))
                .isInstanceOfSatisfying(ModerationException.class, e -> assertThat(e.errorCode())
                        .isEqualTo(ModerationErrorCode.SPOT_REPORT_WINDOW_CLOSED));
    }

    /** A spot without a recorded end whose owner was noted 100 days ago is counted, then its owner note goes. */
    @Test
    void anOwnerNoteWithoutARecordedEndIsCountedAndGoesOnceTheSpotIsOlderThanTheRetentionAndTheMargin() {
        UUID unended = UUID.randomUUID();
        ownedSince(unended, daysAgo(100));

        assertThat(job(true, RETENTION, AppealSettings.DEFAULT_WINDOW, 1000, new SimpleMeterRegistry()).run())
                .isEqualTo(6);
        job(false, RETENTION, AppealSettings.DEFAULT_WINDOW, 1000, new SimpleMeterRegistry()).run();

        assertThat(spotsWithOwnerNotes()).doesNotContain(unended);
    }

    /** A recent spot without a recorded end keeps its owner note, also one noted just inside the margin. */
    @Test
    void aRecentOwnerNoteWithoutARecordedEndStays() {
        UUID notedTenDaysAgo = UUID.randomUUID();
        UUID notedJustInsideTheMargin = UUID.randomUUID();
        ownedSince(notedTenDaysAgo, daysAgo(10));
        ownedSince(notedJustInsideTheMargin, Timestamp.from(NOW.minus(RETENTION).minus(Duration.ofHours(12))));

        job(false, RETENTION, AppealSettings.DEFAULT_WINDOW, 1000, new SimpleMeterRegistry()).run();

        assertThat(spotsWithOwnerNotes()).contains(notedTenDaysAgo, notedJustInsideTheMargin, visible);
    }

    @Test
    void switchedOffItCountsAndDeletesNothing() {
        Map<String, Long> before = noteCounts();
        SpotNotesRetentionJob off = new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC),
                new SimpleMeterRegistry(), AppealSettings.defaults(), false, false, RETENTION, MARGIN, 1000, 50);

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
        SpotNotesRetentionJob job = new SpotNotesRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC), registry,
                new AppealSettings(appealWindow, true), true, dryRun, retention, MARGIN, batchSize, 50);
        jobs.add(job);
        return job;
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(Duration.ofDays(days)));
    }

    private void ended(UUID spot, int daysAgo) {
        jdbc.update("INSERT INTO spot_endings (parking_spot_id, reason, ended_at, recorded_at) VALUES (?, 'EXPIRED', ?, ?)",
                spot, daysAgo(daysAgo), daysAgo(daysAgo));
    }

    private void owned(UUID spot) {
        ownedSince(spot, daysAgo(400));
    }

    private void ownedSince(UUID spot, Timestamp notedAt) {
        jdbc.update("INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)",
                spot, UUID.randomUUID(), notedAt);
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

    private List<UUID> spotsWithOwnerNotes() {
        return jdbc.queryForList("SELECT parking_spot_id FROM spot_owners", UUID.class);
    }

    private Map<String, Long> noteCounts() {
        return Map.of("spot_endings", count("spot_endings"), "spot_owners", count("spot_owners"));
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }
}
