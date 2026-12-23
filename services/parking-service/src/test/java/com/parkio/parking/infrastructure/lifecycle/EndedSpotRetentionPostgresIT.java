package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.ModerationSpotHolds;
import com.parkio.parking.application.port.ModerationSpotHolds.AskedSpot;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.lifecycle.ParkingRecordRetentionJob.Settings;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** The ended-spot retention on the real schema; moderation-service's answer is stubbed. Synthetic data only. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class EndedSpotRetentionPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-22T00:00:00Z");
    private static final String JOB = "ended-spot-retention";
    private static final List<String> SPOT_TABLES = List.of("parking_spots", "parking_spot_verifications",
            "parking_spot_status_history", "parking_spot_view_logs");

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.outcome-validation.enabled", () -> "false");
        registry.add("parkio.lifecycle.trust-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingOwnerFence ownerFence;

    @Autowired
    private OutboxEventAppender outbox;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private ObjectMapper objectMapper;

    private final FakeModeration moderation = new FakeModeration();
    private SimpleMeterRegistry meters;

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<ParkingRecordRetentionJob> jobs = new ArrayList<>();

    @BeforeEach
    void clean() {
        jdbc.execute("TRUNCATE parking_spots, parking_spot_view_logs, outbox_events, erased_user_tombstones CASCADE");
    }

    @ParameterizedTest
    @EnumSource(value = ParkingSpotStatus.class, names = {"FILLED", "EXPIRED", "REJECTED", "REVIEW_FAILED"})
    void aSpotThatEndedLongerAgoThanThePeriodGoesWithItsRowsAndTellsMediaService(ParkingSpotStatus status)
            throws Exception {
        UUID media = UUID.randomUUID();
        UUID due = spot(status.name(), daysAgo(366), media);
        UUID recent = spot(status.name(), daysAgo(364), UUID.randomUUID());

        // The spot, two history rows, a verification and a view.
        assertThat(job(false, 100).run(JOB)).isEqualTo(5);

        // moderation-service learns the photo too: it has no link for photos from before its V16.
        assertThat(moderation.questions).containsExactly(List.of(new AskedSpot(due, media)));
        assertThat(spots()).containsExactly(recent);
        assertThat(counts()).isEqualTo(Map.of("parking_spots", 1L, "parking_spot_verifications", 1L,
                "parking_spot_status_history", 2L, "parking_spot_view_logs", 1L));
        Map<String, Object> event = jdbc.queryForMap(
                "SELECT event_type, aggregate_id, event_id, payload::text AS payload FROM outbox_events");
        assertThat(event).containsEntry("event_type", "ParkingSpotDeleted").containsEntry("aggregate_id", due);
        JsonNode payload = objectMapper.readTree((String) event.get("payload"));
        assertThat(payload.get("eventId").asText()).isEqualTo(event.get("event_id").toString());
        assertThat(payload.get("parkingSpotId").asText()).isEqualTo(due.toString());
        assertThat(payload.get("mediaId").asText()).isEqualTo(media.toString());
        // It names no one: not the owner, not the users who confirmed or opened the spot.
        assertThat(payload.properties()).extracting(Map.Entry::getKey)
                .containsExactlyInAnyOrder("eventId", "parkingSpotId", "mediaId", "occurredAt");
        assertThat(job(false, 100).run(JOB)).isZero();
        assertThat(count("outbox_events")).isEqualTo(1);
    }

    @ParameterizedTest
    @EnumSource(value = ParkingSpotStatus.class, mode = EnumSource.Mode.EXCLUDE,
            names = {"FILLED", "EXPIRED", "REJECTED", "REVIEW_FAILED"})
    void aSpotThatHasNotEndedStaysWhateverItsAge(ParkingSpotStatus status) {
        spot(status.name(), daysAgo(1000), UUID.randomUUID());

        assertThat(job(true, 100).run(JOB)).isZero();
        assertThat(job(false, 100).run(JOB)).isZero();
        assertThat(count("parking_spots")).isEqualTo(1);
    }

    @Test
    void aDryRunCountsWhatARealRunDeletesAndDeletesNothing() {
        spot("EXPIRED", daysAgo(400), UUID.randomUUID());
        spot("FILLED", daysAgo(380), null);
        UUID held = spot("REJECTED", daysAgo(390), UUID.randomUUID());
        moderation.held.add(held);
        spot("EXPIRED", daysAgo(100), UUID.randomUUID());
        Map<String, Long> before = counts();

        assertThat(job(true, 100).run(JOB)).isEqualTo(10);
        assertThat(counts()).isEqualTo(before);
        assertThat(count("outbox_events")).isZero();
        assertThat(meters.get("parkio.parking.ended_spot_retention.dry_run_candidates").gauge().value()).isEqualTo(10);
        assertThat(meters.get("parkio.parking.ended_spot_retention.held").gauge().value()).isEqualTo(1);

        assertThat(job(false, 100).run(JOB)).isEqualTo(10);
        assertThat(spots()).hasSize(2).contains(held);
    }

    /** Each of them refers to the spot and has a retention of its own. */
    @ParameterizedTest
    @ValueSource(strings = {"decision_audit", "outcome_history", "outcome_evaluation_triggers"})
    void aSpotStaysWhileARowOfAnotherTableRefersToIt(String table) {
        UUID spot = spot("EXPIRED", daysAgo(400), UUID.randomUUID());
        jdbc.update(switch (table) {
            case "decision_audit" -> """
                    INSERT INTO decision_audit (id, evaluation_id, parking_spot_id, policy_version,
                        decision_engine_version, shadow_mode_version, evaluated_at, disposition, comparison_category,
                        decisive_rule, risk_band, evidence_profile, hard_constraint_family, snapshot_json)
                    VALUES (gen_random_uuid(), gen_random_uuid(), ?, 'p1', 'e1', 's1', now(), 'PUBLISH', 'MATCH',
                        'NONE', 'LOW', 'BASIC', 'NONE', '{}')""";
            case "outcome_history" -> """
                    INSERT INTO outcome_history (id, evaluation_id, trigger_reference, parking_spot_id, policy_version,
                        snapshot_schema_version, trigger_type, evaluated_at, evidence_cutoff_at, classification,
                        confidence, primary_reason, validation_window_open, snapshot_json)
                    VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ?, 'v1', 'v1', 'CLAIM', now(),
                        now(), 'CONFIRMED_CORRECT', 90, 'COMMUNITY_CLAIM_CONFIRMED', false, '{}')""";
            default -> """
                    INSERT INTO outcome_evaluation_triggers (id, evaluation_id, trigger_reference, parking_spot_id,
                        trigger_type, evidence_cutoff_at)
                    VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ?, 'EXPIRATION', now())""";
        }, spot);

        assertThat(job(true, 100).run(JOB)).isZero();
        assertThat(job(false, 100).run(JOB)).isZero();
        assertThat(spots()).containsExactly(spot);

        jdbc.update("DELETE FROM " + table);
        assertThat(job(false, 100).run(JOB)).isEqualTo(5);
    }

    @Test
    void aSpotModerationNeedsStaysAndDoesNotHoldUpTheSpotsBehindIt() {
        for (int spot = 0; spot < ModerationSpotHolds.MAX_IDS_PER_QUESTION; spot++) {
            moderation.held.add(spot("EXPIRED", daysAgo(500), null));
        }
        UUID behind = spot("EXPIRED", daysAgo(400), null);
        ParkingRecordRetentionJob job = job(false, 1);

        assertThat(job.run(JOB)).isEqualTo(5);

        assertThat(spots()).hasSize(200).doesNotContain(behind);
        assertThat(meters.get("parkio.parking.ended_spot_retention.held").gauge().value()).isEqualTo(200);
        assertThat(moderation.questions).allMatch(question -> question.size() <= 200);
        moderation.held.clear();
        assertThat(job.run(JOB)).isEqualTo(5);
    }

    @Test
    void withoutAnAnswerFromModerationNothingIsDeletedAndTheCountIsNotReported() {
        spot("EXPIRED", daysAgo(400), UUID.randomUUID());
        ParkingRecordRetentionJob dryRun = job(true, 100);
        dryRun.run(JOB);
        var gauge = meters.get("parkio.parking.ended_spot_retention.dry_run_candidates").gauge();
        assertThat(gauge.value()).isEqualTo(5);
        moderation.reachable = false;

        assertThatThrownBy(() -> dryRun.run(JOB)).isInstanceOf(ModerationSpotHolds.HoldsUnknownException.class);
        assertThat(gauge.value()).isEqualTo(5);
        assertThat(job(false, 100).run(JOB)).isZero();

        assertThat(count("parking_spots")).isEqualTo(1);
        assertThat(count("outbox_events")).isZero();
        assertThat(meters.get("parkio.parking.ended_spot_retention.moderation_unanswered").counter().count())
                .isEqualTo(1);
    }

    @Test
    void aRunTakesTheLongestEndedUpToItsBatchAndTheNextGoesOn() {
        UUID newest = spot("EXPIRED", daysAgo(370), null);
        spot("FILLED", daysAgo(400), null);
        spot("EXPIRED", daysAgo(390), null);
        ParkingRecordRetentionJob job = job(false, 2);

        assertThat(job.run(JOB)).isEqualTo(10);
        assertThat(spots()).containsExactly(newest);
        assertThat(job.run(JOB)).isEqualTo(5);
        assertThat(job.run(JOB)).isZero();
    }

    /** An erasure ends a spot without touching updated_at; its history row says when the spot last changed. */
    @Test
    void theHistoryDecidesWhenItIsLaterThanTheSpotsLastUpdate() {
        UUID spot = spot("EXPIRED", daysAgo(400), null);
        history(spot, "ACTIVE", "EXPIRED", daysAgo(200));

        assertThat(job(false, 100).run(JOB)).isZero();
        assertThat(spots()).containsExactly(spot);
    }

    @Test
    void aHeldSpotIsSkippedAndTheSpotOfAnOwnerBeingErasedIsLeftToTheErasure() {
        UUID locked = spot("EXPIRED", daysAgo(400), null);
        UUID ofErased = spot("EXPIRED", daysAgo(390), null);
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) "
                + "SELECT owner_user_id, now() FROM parking_spots WHERE id = ?", ofErased);
        spot("EXPIRED", daysAgo(380), null);
        ParkingRecordRetentionJob job = job(false, 100);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                jdbc.queryForList("SELECT id FROM parking_spots WHERE id = ? FOR UPDATE", locked);
                try {
                    // Less than the lock timeout (5 s), after which a waiting run would go on as well.
                    assertThat(pool.submit(() -> job.run(JOB)).get(4, TimeUnit.SECONDS)).isEqualTo(5);
                } catch (Exception ex) {
                    throw new AssertionError("The retention run waited for the locked spot", ex);
                }
            });
        } finally {
            pool.shutdownNow();
        }

        assertThat(spots()).containsExactlyInAnyOrder(locked, ofErased);
        // The erasure moved the spot to the erased-user id: it goes like any other.
        jdbc.update("UPDATE parking_spots SET owner_user_id = '00000000-0000-4000-8000-000000000001' WHERE id = ?",
                ofErased);
        assertThat(job.run(JOB)).isEqualTo(10);
    }

    /**
     * The erasure of a user who opened and confirmed another owner's spot deletes the view log, then the
     * verification. The retention waits at the view log without holding the verification, so neither fails.
     */
    @Test
    void theErasureOfAUserWhoConfirmedTheSpotDoesNotDeadlockWithTheRetention() throws Exception {
        UUID spot = spot("EXPIRED", daysAgo(400), null);
        UUID confirmer = UUID.randomUUID();
        jdbc.update("UPDATE parking_spot_view_logs SET viewer_user_id = ? WHERE spot_id = ?", confirmer, spot);
        jdbc.update("UPDATE parking_spot_verifications SET verifier_user_id = ? WHERE spot_id = ?", confirmer, spot);
        ParkingRecordRetentionJob job = job(false, 100);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Long> run = new TransactionTemplate(transactionManager).execute(status -> {
                jdbc.update("DELETE FROM parking_spot_view_logs WHERE viewer_user_id = ?", confirmer);
                Future<Long> started = pool.submit(() -> job.run(JOB));
                awaitABlockedSession();
                jdbc.execute("SET LOCAL lock_timeout = '500ms'");
                assertThat(jdbc.update("DELETE FROM parking_spot_verifications WHERE verifier_user_id = ?", confirmer))
                        .isEqualTo(1);
                return started;
            });

            // The spot and its two history rows; the erasure took the other two.
            assertThat(run.get(10, TimeUnit.SECONDS)).isEqualTo(3);
        } finally {
            pool.shutdownNow();
        }
        assertThat(spots()).isEmpty();
    }

    private void awaitABlockedSession() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4);
        while (jdbc.queryForObject("SELECT count(*) FROM pg_locks WHERE NOT granted", Long.class) == 0) {
            assertThat(System.nanoTime()).as("the retention waits for the erasure").isLessThan(deadline);
            try {
                Thread.sleep(20);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(ex);
            }
        }
    }

    /** The spot, its rows and the event commit together or not at all, and the other spots go on. */
    @Test
    void aSpotThatFailsKeepsItsRowsSendsNoEventAndDoesNotStopTheOthers() {
        UUID failing = spot("EXPIRED", daysAgo(400), UUID.randomUUID());
        UUID other = spot("EXPIRED", daysAgo(390), UUID.randomUUID());
        jdbc.execute("""
                CREATE FUNCTION refuse_spot_delete() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF OLD.id = '%s' THEN
                        RAISE EXCEPTION 'refused by the test';
                    END IF;
                    RETURN OLD;
                END $$""".formatted(failing));
        jdbc.execute("CREATE TRIGGER refuse_spot_delete BEFORE DELETE ON parking_spots "
                + "FOR EACH ROW EXECUTE FUNCTION refuse_spot_delete()");
        try {
            assertThat(job(false, 100).run(JOB)).isEqualTo(5);
        } finally {
            jdbc.execute("DROP TRIGGER refuse_spot_delete ON parking_spots");
            jdbc.execute("DROP FUNCTION refuse_spot_delete()");
        }

        assertThat(spots()).containsExactly(failing);
        assertThat(count("parking_spot_status_history")).isEqualTo(2);
        assertThat(jdbc.queryForList("SELECT aggregate_id FROM outbox_events", UUID.class)).containsExactly(other);
    }

    @Test
    void importedParkingRecordsAreNotTouched() {
        String imported = """
                SELECT string_agg(c.relname || '=' || (xpath('/row/c/text()', query_to_xml(
                           format('SELECT count(*) AS c FROM %I', c.relname), false, true, '')))[1]::text, ',' ORDER BY c.relname)
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind = 'r'
                  AND (c.relname LIKE 'municipal%' OR c.relname LIKE 'parking_facilit%' OR c.relname LIKE 'roadside%')
                """;
        String before = jdbc.queryForObject(imported, String.class);
        spot("EXPIRED", daysAgo(400), null);

        assertThat(job(false, 100).run(JOB)).isEqualTo(5);

        assertThat(before).contains("municipal");
        assertThat(jdbc.queryForObject(imported, String.class)).isEqualTo(before);
    }

    /** The hourly search, as the job sends it, must not read every spot ever shared (V62). */
    @Test
    void theLongestEndedSpotsAreFoundThroughThePartialIndex() {
        List<String> plan = new TransactionTemplate(transactionManager).execute(status -> {
            // 20,000 spots, one in fifty ended before the period; rolled back with the statistics.
            status.setRollbackOnly();
            jdbc.update("""
                    INSERT INTO parking_spots (id, owner_user_id, latitude, longitude, suitable_vehicle_types,
                        parking_context, legal_status, status, expires_at, moderation_deadline_at, created_at, updated_at)
                    SELECT gen_random_uuid(), gen_random_uuid(), 38.42, 27.14, 'CAR', 'STREET', 'LEGAL', 'EXPIRED', at,
                           at, at, at
                    FROM (SELECT ?::timestamptz - n * INTERVAL '26 minutes'
                                 - CASE WHEN n % 50 = 0 THEN INTERVAL '366 days' ELSE INTERVAL '0' END AS at
                          FROM generate_series(1, 20000) AS n) AS ended
                    """, daysAgo(0));
            jdbc.execute("ANALYZE parking_spots");
            return jdbc.queryForList("EXPLAIN " + EndedSpotRetention.PAGE, String.class, daysAgo(365), daysAgo(365),
                    new Timestamp(0), new UUID(0, 0), 200);
        });

        assertThat(String.join("\n", plan)).contains("idx_parking_spots_ended")
                .doesNotContain("Seq Scan on parking_spots ");
    }

    private ParkingRecordRetentionJob job(boolean dryRun, int batchSize) {
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        Settings off = new Settings(false, true, Duration.ofDays(30), 100);
        meters = new SimpleMeterRegistry();
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, clock, meters, off, off, off, off, off,
                List.of(new EndedSpotRetention(jdbc, ownerFence, moderation, outbox, transactionManager, clock, meters,
                        true, dryRun, Duration.ofDays(365), batchSize)));
        jobs.add(job);
        return job;
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(days, ChronoUnit.DAYS));
    }

    private List<UUID> spots() {
        return jdbc.queryForList("SELECT id FROM parking_spots", UUID.class);
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }

    private Map<String, Long> counts() {
        Map<String, Long> counts = new LinkedHashMap<>();
        SPOT_TABLES.forEach(table -> counts.put(table, count(table)));
        return counts;
    }

    /** With two history rows, a verification and a view. */
    private UUID spot(String status, Timestamp endedAt, UUID media) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude,
                    suitable_vehicle_types, parking_context, legal_status, status, expires_at, moderation_deadline_at,
                    created_at, updated_at)
                VALUES (?, ?, ?, 38.42, 27.14, 'CAR', 'STREET', 'LEGAL', ?, ?, ?, ?, ?)
                """, id, UUID.randomUUID(), media, status, endedAt, endedAt, endedAt, endedAt);
        history(id, null, "PENDING_VALIDATION", endedAt);
        history(id, "ACTIVE", status, endedAt);
        jdbc.update("INSERT INTO parking_spot_verifications (id, spot_id, verifier_user_id, result, created_at) "
                + "VALUES (gen_random_uuid(), ?, gen_random_uuid(), 'AVAILABLE', ?)", id, endedAt);
        jdbc.update("INSERT INTO parking_spot_view_logs (id, spot_id, viewer_user_id, created_at) "
                + "VALUES (gen_random_uuid(), ?, gen_random_uuid(), ?)", id, endedAt);
        return id;
    }

    private void history(UUID spot, String previous, String next, Timestamp at) {
        jdbc.update("INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at) "
                + "VALUES (gen_random_uuid(), ?, ?, ?, 'TEST', ?)", spot, previous, next, at);
    }

    private static final class FakeModeration implements ModerationSpotHolds {
        private final Set<UUID> held = new HashSet<>();
        private final List<List<AskedSpot>> questions = new ArrayList<>();
        private boolean reachable = true;

        @Override
        public Set<UUID> heldSpots(List<AskedSpot> spots) {
            questions.add(spots);
            if (!reachable) {
                throw new HoldsUnknownException("moderation-service not reached");
            }
            return spots.stream().map(AskedSpot::spotId).filter(held::contains).collect(Collectors.toSet());
        }
    }
}
