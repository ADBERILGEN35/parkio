package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.TrustShadowRowProcessor;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.application.trust.TrustShadowPolicy;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeHistoryJpaRepository;
import com.parkio.parking.infrastructure.persistence.trust.OutcomeHistoryRecordReader;
import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeEvaluation;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.outcome.OutcomeSnapshot;
import com.parkio.parking.outcome.confidence.OutcomeConfidence;
import com.parkio.parking.outcome.evaluation.OutcomeEvaluationContext;
import com.parkio.parking.outcome.evidence.OutcomeEvidence;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import com.parkio.parking.outcome.history.OutcomeHistoryRecord;
import com.parkio.parking.outcome.policy.OutcomePolicyVersion;
import com.parkio.parking.outcome.port.OutcomeHistoryPort;
import com.parkio.parking.outcome.timeline.OutcomeTimeline;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.jpa.repository.Query;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * What one tick of the trust job reads once the outcomes of a year are settled, and that a claim which reads on
 * from the first pending outcome, instead of reading all of them, loses none.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class TrustClaimReadsPostgresIT {

    private static final String V1 = "trust-policy-v1";
    private static final String V2 = "trust-policy-v2";
    private static final int SETTLED = 20_000;
    private static final long READ_AT_MOST = 1_000;
    /** The driver prepares a statement at its fifth run, and the server weighs one plan for all values after five more. */
    private static final int TICKS = 15;

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_trust_claim_reads_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private OutcomeHistoryJpaRepository outcomeRows;
    @Autowired private OutcomeHistoryRecordReader historyReader;
    @Autowired private TrustShadowAttemptsAdapter attempts;
    @Autowired private OutcomeHistoryPeriod period;
    @Autowired private TrustShadowRowProcessor processor;
    @Autowired private OutcomeHistoryPort outcomeHistory;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private final PassingClock clock = new PassingClock();
    private ValidatedOutcomeForTrustReadRepositoryAdapter claims;

    @BeforeEach
    void emptyTablesAndANewProcess() {
        for (String table : List.of("trust_shadow_outcome_attempts", "trust_snapshot", "trust_ledger",
                "outcome_history", "parking_spots")) {
            jdbc.update("DELETE FROM " + table);
        }
        claims = process(V1);
    }

    @Test
    void aTickReadsWhatIsNewAndNotTheSettledOutcomesOfAYear() {
        settledOutcomes(SETTLED);
        tick(100);

        for (int number = 1; number <= TICKS; number++) {
            UUID fresh = evidence();
            Tick tick = tick(100);
            assertThat(tick.claimed()).as("claimed by tick %d", number).containsExactly(fresh);
            assertThat(tick.rowsRead()).as("rows tick %d read", number).isLessThan(READ_AT_MOST);
            settle(tick);
        }
        Tick idle = tick(100);
        assertThat(idle.claimed()).isEmpty();
        assertThat(idle.rowsRead()).as("rows a tick without new outcomes read").isLessThan(READ_AT_MOST);
    }

    /** The three reads of a tick as PostgreSQL ran them, with the values of a tick that is not the first. */
    @Test
    void thePlansOfATickWalkTheOutcomesInTheOrderTheyWereStored() throws Exception {
        settledOutcomes(SETTLED);
        evidence();

        for (String read : List.of(
                "findFirstPendingReporterOutcome", "claimPendingReporterOutcomes", "claimFailedReporterOutcomes")) {
            JsonNode plan = explain(read);
            assertThat(rowsRead(plan)).as("rows read by %s: %s", read, plan.toPrettyString()).isLessThan(READ_AT_MOST);
            if (!read.equals("claimFailedReporterOutcomes")) {
                assertThat(plan.toString()).as(read).contains("\"Index Name\":\"idx_outcome_history_created\"");
            }
        }
    }

    /**
     * An outcome takes its time before its transaction commits, so it can appear behind a later one, which is settled
     * already or still waits because the tick that claimed it wrote nothing.
     */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void anOutcomeThatCommitsAfterALaterOneIsStillClaimed(boolean laterIsSettled) throws Exception {
        tick(100);
        CountDownLatch stored = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<UUID> late = pool.submit(() -> new TransactionTemplate(transactionManager).execute(open -> {
                UUID outcome = evidence();
                stored.countDown();
                await(commit);
                return outcome;
            }));
            await(stored);
            UUID later = evidence();
            Tick tick = tick(100);
            assertThat(tick.claimed()).containsExactly(later);
            if (laterIsSettled) {
                settle(tick);
                assertThat(tick(100).claimed()).isEmpty();
            }

            commit.countDown();
            UUID outcome = late.get(15, TimeUnit.SECONDS);
            assertThat(tick(100).claimed())
                    .containsExactlyInAnyOrderElementsOf(laterIsSettled ? List.of(outcome) : List.of(outcome, later));
        } finally {
            commit.countDown();
            pool.shutdownNow();
        }
    }

    /** The reward and the fraud job lock the same rows, and a claim skips what another transaction holds. */
    @Test
    void anOutcomeAnotherTransactionHoldsIsClaimedOnceItIsFree() throws Exception {
        UUID held = evidenceStored(Duration.ofDays(5));
        UUID fresh = evidence();
        try (Connection other = DriverManager.getConnection(
                POSTGIS.getJdbcUrl(), POSTGIS.getUsername(), POSTGIS.getPassword());
             Statement statement = other.createStatement()) {
            other.setAutoCommit(false);
            statement.execute("SELECT id FROM outcome_history WHERE id = '" + held + "' FOR NO KEY UPDATE");

            Tick tick = tick(100);
            assertThat(tick.claimed()).containsExactly(fresh);
            settle(tick);
            assertThat(tick(100).claimed()).isEmpty();
            other.rollback();
        }

        assertThat(tick(100).claimed()).containsExactly(held);
    }

    @Test
    void aBacklogIsClaimedInBatchesFromTheOldestOn() {
        UUID first = evidenceStored(Duration.ofDays(5));
        UUID second = evidenceStored(Duration.ofDays(4));
        UUID third = evidenceStored(Duration.ofDays(3));

        for (UUID next : List.of(first, second, third)) {
            Tick tick = tick(1);
            assertThat(tick.claimed()).containsExactly(next);
            settle(tick);
        }
    }

    /** A process that stops between its claim and the ledger rows leaves no trace of the claim. */
    @Test
    void outcomesOfATickThatWroteNothingAreClaimedAgain() {
        UUID old = evidenceStored(Duration.ofDays(5));
        UUID fresh = evidence();

        assertThat(tick(100).claimed()).containsExactly(old, fresh);
        assertThat(tick(100).claimed()).containsExactly(old, fresh);
    }

    /** The claims read on behind an outcome that failed; it is claimed again at once, and later a day at a time. */
    @Test
    void anOutcomeThatFailedIsClaimedWhenItsNextTryIsDueHoweverLongAgoItWasStored() {
        UUID failing = evidenceStored(Duration.ofDays(5));
        for (int run = 1; run <= TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE; run++) {
            assertThat(tick(100).claimed()).as("run %d", run).containsExactly(failing);
            attempts.recordFailure(failing, TrustShadowFailureStage.SNAPSHOT_WRITE_FAILURE);
        }
        assertThat(tick(100).claimed()).as("set aside").isEmpty();

        jdbc.update("UPDATE trust_shadow_outcome_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        assertThat(tick(100).claimed()).as("a day later").containsExactly(failing);
    }

    @Test
    void outcomesThatFailedAndNewOnesShareTheBatch() {
        UUID failed = evidenceStored(Duration.ofDays(5));
        attempts.recordFailure(failed, TrustShadowFailureStage.SNAPSHOT_WRITE_FAILURE);
        UUID older = evidenceStored(Duration.ofDays(2));
        evidence();

        assertThat(tick(2).claimed()).containsExactly(failed, older);
    }

    /** Whatever got behind the start of the claims, such as an outcome stored with a wrong clock, waits a day at most. */
    @Test
    void onceADayAClaimLooksAtEveryOutcomeAgain() {
        tick(100);
        UUID behind = evidenceStored(Duration.ofDays(5));
        clock.pass(Duration.ofHours(23));
        assertThat(tick(100).claimed()).isEmpty();

        clock.pass(Duration.ofHours(2));
        assertThat(tick(100).claimed()).containsExactly(behind);
    }

    /** D-C2: a switch of the policy is a restart, and every outcome is evaluated again under the new version. */
    @Test
    void aProcessWithAnotherPolicyVersionStartsAtTheFirstOutcome() {
        UUID first = evidenceStored(Duration.ofDays(5));
        UUID second = evidenceStored(Duration.ofDays(4));
        settle(tick(100));
        assertThat(tick(100).claimed()).isEmpty();

        claims = process(V2);

        assertThat(tick(100).claimed()).containsExactly(first, second);
    }

    private record Tick(List<ValidatedOutcomeForTrust> outcomes, long rowsRead) {

        List<UUID> claimed() {
            return outcomes.stream()
                    .map(ValidatedOutcomeForTrust::outcomeRecord).map(OutcomeHistoryRecord::recordId).toList();
        }
    }

    /** The claims of a process that has just started. */
    private ValidatedOutcomeForTrustReadRepositoryAdapter process(String policyVersion) {
        return new ValidatedOutcomeForTrustReadRepositoryAdapter(outcomeRows, historyReader,
                TrustShadowObserverPort.noop(), attempts, new TrustShadowPolicy(policyVersion), period, clock);
    }

    /** One claim in the transaction of a tick, with the rows PostgreSQL read for it. */
    private Tick tick(int limit) {
        return new TransactionTemplate(transactionManager).execute(status -> {
            long before = rowsRead();
            List<ValidatedOutcomeForTrust> claimed = claims.claimPendingReporterOutcomes(limit);
            return new Tick(claimed, rowsRead() - before);
        });
    }

    /** What the job does with the outcomes it claimed: each gets its ledger row. */
    private void settle(Tick tick) {
        assertThat(tick.outcomes()).isNotEmpty().allSatisfy(outcome -> assertThat(processor.process(outcome).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED));
    }

    private long rowsRead() {
        return jdbc.queryForObject("SELECT sum(COALESCE(seq_tup_read, 0) + COALESCE(idx_tup_fetch, 0)) "
                + "FROM pg_stat_xact_user_tables", Long.class);
    }

    private JsonNode explain(String read) throws Exception {
        String sql = Arrays.stream(OutcomeHistoryJpaRepository.class.getMethods())
                .filter(method -> method.getName().equals(read)).findFirst().orElseThrow()
                .getAnnotation(Query.class).value();
        String plan = new NamedParameterJdbcTemplate(jdbc).queryForObject(
                "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql,
                Map.of("evidenceOutcomes", ValidatedOutcomeForTrustReadRepositoryAdapter.EVIDENCE_OUTCOMES,
                        "policyVersion", V1,
                        "erasedOwner", AccountErasureHandler.ERASED_USER_SENTINEL,
                        "evaluatedFrom", Timestamp.from(Instant.now().minus(Duration.ofDays(365))),
                        "createdFrom", Timestamp.from(Instant.now().minus(Duration.ofMinutes(10))),
                        "limit", 100),
                String.class);
        return new ObjectMapper().readTree(plan).get(0).get("Plan");
    }

    /** Rows the scans of a plan handed on or threw away, over all their runs. */
    private static long rowsRead(JsonNode plan) {
        long rows = 0;
        if (plan.get("Node Type").asText().contains("Scan")) {
            rows = Math.round((plan.path("Actual Rows").asDouble() + plan.path("Rows Removed by Filter").asDouble()
                    + plan.path("Rows Removed by Index Recheck").asDouble()) * plan.path("Actual Loops").asDouble());
        }
        for (JsonNode child : plan.path("Plans")) {
            rows += rowsRead(child);
        }
        return rows;
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(15, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new AssertionError(ex);
        }
    }

    /** Outcomes of the last year that already have their ledger row, each of its own spot and one reporter in 400. */
    private void settledOutcomes(int count) {
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                SELECT md5('spot' || n)::uuid, md5('owner' || n %% 400)::uuid, gen_random_uuid(), 41.0, 29.0,
                    ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography, 'CAR', 'STREET', 'LEGAL', 'EXPIRED', now()
                FROM generate_series(1, %1$d) AS n
                """.formatted(count));
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json, created_at)
                SELECT md5('outcome' || n)::uuid, gen_random_uuid(), md5('spot' || n)::uuid, 'v1', 'v1', 'VERIFICATION',
                    gen_random_uuid(), at, at, 'CONFIRMED_CORRECT', 90, 'COMMUNITY_CLAIM_CONFIRMED', false, '{}', at
                FROM (SELECT n, now() - interval '1 hour' - n * interval '350 days' / %1$d AS at
                      FROM generate_series(1, %1$d) AS n) AS outcomes
                """.formatted(count));
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'REPORTER', ps.owner_user_id, 'PARKING_REPORT_ACCURACY',
                    'trust-policy-v1', 'trust-snapshot-v1', 'trust-attribution-v1', oh.id, gen_random_uuid(),
                    oh.parking_spot_id, 'VALIDATED_OUTCOME_REPORTER', 'REPORTER', 'DIRECT', 'ELIGIBLE', 'POSITIVE',
                    'DEVELOPING', oh.evaluated_at, '{}', '{}', '{}'
                FROM outcome_history oh JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                """);
        jdbc.execute("ANALYZE parking_spots, outcome_history, trust_ledger, trust_shadow_outcome_attempts");
    }

    /** Stores an outcome that is trust evidence and has no ledger row yet. */
    private UUID evidence() {
        return evidenceStored(Duration.ZERO);
    }

    private UUID evidenceStored(Duration ago) {
        Instant storedAt = Instant.now().minus(ago).truncatedTo(ChronoUnit.MICROS);
        UUID spot = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, gen_random_uuid(), 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'CAR', 'STREET', 'LEGAL', 'ACTIVE', now())
                """, spot, UUID.randomUUID());
        OutcomeHistoryRecord record = record(spot, storedAt);
        outcomeHistory.append(record);
        return record.recordId();
    }

    private static OutcomeHistoryRecord record(UUID spot, Instant evaluatedAt) {
        OutcomeClassification classification = OutcomeClassification.CONFIRMED_CORRECT;
        OutcomeReason reason = OutcomeReason.COMMUNITY_CLAIM_CONFIRMED;
        OutcomeConfidence confidence = OutcomeConfidence.of(95);
        OutcomePolicyVersion policy = OutcomePolicyVersion.of("outcome-policy-v1");
        Instant publishedAt = evaluatedAt.minus(Duration.ofMinutes(30));
        Instant expiresAt = publishedAt.plus(Duration.ofMinutes(10));
        OutcomeTimeline timeline = OutcomeTimeline.of(publishedAt, expiresAt, List.of());
        OutcomeEvaluation evaluation = new OutcomeEvaluation(spot, classification, confidence, reason,
                Set.of(reason), timeline, Duration.ofMinutes(60), false, policy, evaluatedAt);
        OutcomeSnapshot snapshot = new OutcomeSnapshot(
                new OutcomeEvidence(spot, ParkingSpotStatus.ACTIVE, publishedAt.minusSeconds(30), publishedAt,
                        expiresAt, evaluatedAt, 1, 0, 0.9, timeline),
                new OutcomeEvaluationContext(evaluatedAt, policy, Duration.ofMinutes(10)), evaluation);
        return new OutcomeHistoryRecord(UUID.randomUUID(), UUID.randomUUID(), spot, policy, "outcome-snapshot-v1",
                OutcomeEvaluationTrigger.PUBLICATION, UUID.randomUUID(), evaluatedAt, evaluatedAt, snapshot,
                classification, confidence, reason, false, evaluatedAt);
    }

    /** The real time and what the test let pass. */
    private static final class PassingClock extends Clock {

        private volatile Duration passed = Duration.ZERO;

        void pass(Duration time) {
            passed = passed.plus(time);
        }

        @Override
        public Instant instant() {
            return Instant.now().plus(passed);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }
}
