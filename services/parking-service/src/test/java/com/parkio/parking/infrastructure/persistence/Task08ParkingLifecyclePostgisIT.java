package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.application.OutcomeValidationApplicationService;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.application.port.OutcomeOperationalizationObserverPort;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.infrastructure.lifecycle.OutcomeValidationTriggerJob;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import com.parkio.parking.testsupport.PostgisTestImages;
import org.testcontainers.utility.DockerImageName;

/**
 * Task 8 verification gate: representative parking lifecycle against real PostGIS.
 * Complements H2 MockMvc idempotency tests and session concurrency ITs with an
 * explicit create → AI pass → verify → claim path, persistence, invalid
 * transitions, idempotent replay, and a two-claimer race on PostgreSQL.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
class Task08ParkingLifecyclePostgisIT {

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();
    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_parking_task08_it")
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
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingApplicationService parking;

    @Autowired
    private OutcomeEvaluationTriggerPort triggerPort;

    @Autowired
    private OutcomeValidationApplicationService outcomeValidation;

    @Autowired
    private OutcomeOperationalizationObserverPort outcomeObserver;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private MeterRegistry meters;

    @MockitoBean
    private MediaReadinessPort mediaReadiness;

    @BeforeEach
    void clearTables() {
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM trust_snapshot");
        jdbc.update("DELETE FROM trust_ledger");
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spot_verifications");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_sessions");
        jdbc.update("DELETE FROM parking_spots");
    }

    @Test
    void successfulLifecyclePersistsCreateVerifyAndClaimOnPostgres() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID verifier = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();

        UUID spotId = createdSpotId(owner);
        assertThat(count("parking_spots")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM parking_spots WHERE id = ?", String.class, spotId))
                .isEqualTo("ACTIVE");

        verify(verifier, spotId, UUID.randomUUID().toString(), "AVAILABLE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("VERIFIED"));
        assertThat(count("parking_spot_verifications")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM parking_spots WHERE id = ?", String.class, spotId))
                .isEqualTo("VERIFIED");

        claim(claimer, spotId, UUID.randomUUID().toString())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("FILLED"));
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM parking_spots WHERE id = ?", String.class, spotId))
                .isEqualTo("FILLED");
        assertThat(jdbc.queryForObject(
                        """
                        SELECT count(*) FROM parking_sessions
                        WHERE user_id = ? AND parking_source = 'COMMUNITY' AND status = 'ACTIVE'
                        """,
                        Integer.class,
                        claimer))
                .isEqualTo(1);
    }

    @Test
    void invalidTransitionIsRejectedWithoutCorruptingPersistedSpot() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = createdSpotId(owner);

        // Owner cannot claim their own spot (forbidden domain rule).
        claim(owner, spotId, UUID.randomUUID().toString())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWNER_CANNOT_CLAIM"));

        assertThat(jdbc.queryForObject(
                        "SELECT status FROM parking_spots WHERE id = ?", String.class, spotId))
                .isEqualTo("ACTIVE");
        assertThat(count("parking_sessions")).isEqualTo(0);
    }

    @Test
    void idempotentCreateReplayDoesNotDuplicateRows() throws Exception {
        UUID userId = UUID.randomUUID();
        String key = UUID.randomUUID().toString();
        String body = createBody(UUID.randomUUID(), "task08-idempotent");

        MvcResult first = create(userId, key, body);
        String spotId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(spotId));

        assertThat(count("parking_spots")).isEqualTo(1);
        assertThat(count("parking_spot_status_history")).isEqualTo(1);
        assertThat(count("outbox_events")).isEqualTo(1);
    }

    @Test
    void duplicateSubmissionWithDifferentBodyConflicts() throws Exception {
        UUID userId = UUID.randomUUID();
        String key = UUID.randomUUID().toString();

        create(userId, key, createBody(UUID.randomUUID(), "first"));
        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(UUID.randomUUID(), "different")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_CONFLICT"));

        assertThat(count("parking_spots")).isEqualTo(1);
    }

    /** Spots created in the same instant: the limited list must start where the whole list starts. */
    @Test
    void mySpotsWithTheSameCreationTimeAreOrderedByIdBothWithAndWithoutALimit() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID first = createdSpotId(owner);
        UUID second = createdSpotId(owner);
        // PostgreSQL orders uuids by their bytes, as their text does; UUID.compareTo is signed.
        UUID lower = first.toString().compareTo(second.toString()) < 0 ? first : second;
        UUID higher = lower.equals(first) ? second : first;
        for (UUID spot : List.of(higher, lower)) {
            jdbc.update("UPDATE parking_spots SET created_at = TIMESTAMPTZ '2026-12-09 10:00:00+00' WHERE id = ?",
                    spot);
        }

        assertThat(parking.listMySpots(owner, null)).extracting(ParkingSpot::id).containsExactly(higher, lower);
        assertThat(parking.listMySpots(owner, 1)).extracting(ParkingSpot::id).containsExactly(higher);
    }

    /**
     * A trigger type this build cannot read (written by a newer build, or by hand) used to fail
     * the whole batch before any row was handled, on every run, and its failure count never moved.
     */
    @Test
    void anUnreadableTriggerIsCountedAndDeadLetteredWhileTheRestOfTheBatchIsProcessed() throws Exception {
        UUID spotId = createdSpotId(UUID.randomUUID());
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        UUID unreadable = insertTrigger(spotId, "A_TYPE_FROM_A_NEWER_BUILD", "2026-12-09 09:00:00+00");
        UUID readable = insertTrigger(spotId, "EXPIRATION", "2026-12-09 09:01:00+00");
        double unreadableDeadLetteredBefore = deadLettered("UNREADABLE_TRIGGER");
        Runnable tick = triggerJobTick();

        tick.run();

        assertThat(jdbc.queryForObject("SELECT processed FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                Boolean.class, readable)).isTrue();
        assertThat(jdbc.queryForObject(
                "SELECT failure_count FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                Integer.class, unreadable)).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                "SELECT last_failure_stage FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                String.class, unreadable)).isEqualTo("UNREADABLE_TRIGGER");

        for (int run = 1; run < 10; run++) {
            tick.run();
        }
        assertThat(jdbc.queryForObject(
                "SELECT dead_lettered FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                Boolean.class, unreadable)).isTrue();
        assertThat(jdbc.queryForObject(
                "SELECT processed FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                Boolean.class, unreadable)).isFalse();
        assertThat(deadLettered("UNREADABLE_TRIGGER")).isEqualTo(unreadableDeadLetteredBefore + 1);
    }

    /**
     * A database error while one trigger is handled (here: its "processed" update is refused) used
     * to roll back the whole batch, its failure count with it, so the same batch came back every
     * run. The other rows must go through, the failing one must count up to the dead-letter limit
     * (3 in tests), and after that nothing holds the queue.
     */
    @Test
    void aDatabaseErrorOnOneTriggerFailsOnlyThatTriggerUntilItIsDeadLettered() throws Exception {
        UUID spotId = createdSpotId(UUID.randomUUID());
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        UUID failing = insertTrigger(spotId, "EXPIRATION", "2026-12-09 09:00:00+00");
        UUID first = insertTrigger(spotId, "EXPIRATION", "2026-12-09 09:01:00+00");
        UUID second = insertTrigger(spotId, "EXPIRATION", "2026-12-09 09:02:00+00");
        jdbc.execute("""
                CREATE FUNCTION task08_refuse_processed() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.processed AND NEW.evaluation_id = '%s' THEN
                        RAISE EXCEPTION 'refused by the test';
                    END IF;
                    RETURN NEW;
                END $$""".formatted(failing));
        jdbc.execute("""
                CREATE TRIGGER task08_refuse_processed BEFORE UPDATE ON outcome_evaluation_triggers
                FOR EACH ROW EXECUTE FUNCTION task08_refuse_processed()""");
        double persistenceDeadLetteredBefore = deadLettered("PERSISTENCE_FAILURE");
        try {
            Runnable tick = triggerJobTick();
            for (int run = 1; run <= 3; run++) {
                tick.run();
                assertThat(processed(first)).as("run %d", run).isTrue();
                assertThat(processed(second)).as("run %d", run).isTrue();
                assertThat(jdbc.queryForObject(
                        "SELECT failure_count FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                        Integer.class, failing)).as("run %d", run).isEqualTo(run);
            }
            assertThat(jdbc.queryForObject(
                    "SELECT dead_lettered FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                    Boolean.class, failing)).isTrue();
            assertThat(deadLettered("PERSISTENCE_FAILURE")).isEqualTo(persistenceDeadLetteredBefore + 1);

            UUID later = insertTrigger(spotId, "EXPIRATION", "2026-12-09 09:03:00+00");
            tick.run();
            assertThat(processed(later)).isTrue();
            assertThat(jdbc.queryForObject(
                    "SELECT failure_count FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                    Integer.class, failing)).isEqualTo(3);
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS task08_refuse_processed ON outcome_evaluation_triggers");
            jdbc.execute("DROP FUNCTION IF EXISTS task08_refuse_processed()");
        }
    }

    /**
     * A claim can be taken back for five minutes. Its trigger used to be evaluated within a minute, and the
     * spot stayed confirmed in the shadow evidence by a claim nobody made. Now it waits for the undo window,
     * and an undo withdraws it.
     */
    @Test
    void aClaimIsEvaluatedOnlyOnceItCanNoLongerBeTakenBack() throws Exception {
        UUID undoneSpot = createdSpotId(UUID.randomUUID());
        UUID keptSpot = createdSpotId(UUID.randomUUID());
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        UUID regretful = UUID.randomUUID();
        claim(regretful, undoneSpot, UUID.randomUUID().toString()).andExpect(status().isOk());
        claim(UUID.randomUUID(), keptSpot, UUID.randomUUID().toString()).andExpect(status().isOk());
        Runnable tick = triggerJobTick();

        tick.run();
        assertThat(count("outcome_history")).isZero();

        parking.cancelParkingSession(regretful, jdbc.queryForObject(
                "SELECT id FROM parking_sessions WHERE user_id = ?", UUID.class, regretful));
        assertThat(jdbc.queryForObject("SELECT status FROM parking_spots WHERE id = ?", String.class, undoneSpot))
                .isEqualTo("ACTIVE");
        assertThat(jdbc.queryForObject("SELECT processed FROM outcome_evaluation_triggers WHERE parking_spot_id = ?",
                Boolean.class, undoneSpot)).isTrue();
        // Past the window and the minute a late cancel may take to commit.
        jdbc.update("UPDATE outcome_evaluation_triggers SET created_at = created_at - INTERVAL '6 minutes'");
        tick.run();

        assertThat(jdbc.queryForList("SELECT parking_spot_id FROM outcome_history", UUID.class))
                .containsExactly(keptSpot);
        assertThat(jdbc.queryForObject("SELECT primary_reason FROM outcome_history", String.class))
                .isEqualTo("COMMUNITY_CLAIM_CONFIRMED");
    }

    private boolean processed(UUID evaluationId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT processed FROM outcome_evaluation_triggers WHERE evaluation_id = ?",
                Boolean.class, evaluationId));
    }

    /** The job is off in tests; this is one run of it. */
    private Runnable triggerJobTick() {
        OutcomeValidationTriggerJob job = new OutcomeValidationTriggerJob(
                triggerPort, outcomeValidation, outcomeObserver, java.time.Clock.systemUTC(), transactionManager, 100,
                java.time.Duration.ofSeconds(30));
        return job::processPendingTriggers;
    }

    private double deadLettered(String stage) {
        Counter counter = meters.find("parkio.parking.outcome.trigger.dead_lettered").tag("stage", stage).counter();
        return counter == null ? 0 : counter.count();
    }

    private UUID insertTrigger(UUID spotId, String type, String createdAt) {
        UUID evaluationId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outcome_evaluation_triggers (id, evaluation_id, parking_spot_id, trigger_type,
                    trigger_reference, evidence_cutoff_at, created_at)
                VALUES (?, ?, ?, ?, ?, TIMESTAMPTZ '2026-12-09 09:30:00+00', CAST(? AS TIMESTAMPTZ))
                """,
                UUID.nameUUIDFromBytes(("outcome-trigger|" + evaluationId).getBytes(StandardCharsets.UTF_8)),
                evaluationId, spotId, type, UUID.randomUUID(), createdAt);
        return evaluationId;
    }

    /** A create looks its photo up while it holds the photo's lock; that must not read every spot. */
    @Test
    void photoLookupOfACreateIsServedByAnIndex() {
        assertThat(planOf("SELECT 1 FROM parking_spots WHERE media_id = " + NO_ONE
                + " AND status <> 'REVIEW_FAILED'")).contains("idx_parking_spots_media_id");
    }

    /**
     * What one account erasure looks up by the user alone, in tables that only grow. The older
     * indexes of these tables lead with the subject type or cover only part of the rows.
     */
    @Test
    void accountErasureLookupsAreServedByIndexes() {
        assertThat(planOf("DELETE FROM parking_sessions WHERE user_id = " + NO_ONE))
                .contains("idx_parking_sessions_user_id ");
        assertThat(planOf("UPDATE trust_ledger SET subject_id = subject_id WHERE subject_id = " + NO_ONE))
                .contains("idx_trust_ledger_subject_id ");
        assertThat(planOf("SELECT id FROM trust_snapshot WHERE subject_id = " + NO_ONE))
                .contains("idx_trust_snapshot_subject_id ");
        assertThat(planOf("UPDATE fraud_evaluation_ledger SET subject_id = subject_id WHERE subject_id = " + NO_ONE))
                .contains("idx_fraud_evaluation_ledger_subject_id ");
        assertThat(planOf("UPDATE pending_reward_ledger SET reward_subject_id = reward_subject_id"
                + " WHERE reward_subject_id = " + NO_ONE))
                .contains("idx_pending_reward_ledger_subject_id ");
    }

    private static final String NO_ONE = "'00000000-0000-0000-0000-000000000000'";

    /** The plan of a statement when a sequential scan is the last resort: what the planner can use. */
    private String planOf(String sql) {
        return jdbc.execute((ConnectionCallback<String>) connection -> {
            connection.setAutoCommit(false);
            try (Statement statement = connection.createStatement()) {
                // An almost empty table is read as a whole otherwise.
                statement.execute("SET LOCAL enable_seqscan = off");
                StringBuilder lines = new StringBuilder();
                try (ResultSet rows = statement.executeQuery("EXPLAIN " + sql)) {
                    while (rows.next()) {
                        lines.append(rows.getString(1)).append('\n');
                    }
                }
                return lines.toString();
            } finally {
                connection.rollback();
                connection.setAutoCommit(true);
            }
        });
    }

    @Test
    void concurrentCreatesFromOnePhotoMakeOneSpot() throws Exception {
        UUID owner = UUID.randomUUID();
        String body = createBody(UUID.randomUUID(), "task08-one-photo");
        int requests = 4;
        ExecutorService pool = Executors.newFixedThreadPool(requests);
        CyclicBarrier start = new CyclicBarrier(requests);
        try {
            List<Future<MvcResult>> answers = new java.util.ArrayList<>();
            for (int i = 0; i < requests; i++) {
                answers.add(pool.submit(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    // Each request carries its own key, so the idempotency record cannot merge them.
                    return mockMvc.perform(authenticated(post("/api/v1/parking/spots"), owner)
                                    .header("Idempotency-Key", UUID.randomUUID().toString())
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(body))
                            .andReturn();
                }));
            }
            List<Integer> statuses = new java.util.ArrayList<>();
            for (Future<MvcResult> answer : answers) {
                org.springframework.mock.web.MockHttpServletResponse response =
                        answer.get(30, TimeUnit.SECONDS).getResponse();
                statuses.add(response.getStatus());
                if (response.getStatus() != 201) {
                    assertThat(response.getContentAsString()).contains("MEDIA_ALREADY_USED");
                }
            }

            assertThat(statuses).containsExactlyInAnyOrder(201, 409, 409, 409);
            assertThat(count("parking_spots")).isEqualTo(1);
            assertThat(count("outbox_events")).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentClaimsCommitExactlyOneActiveCommunitySession() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID claimerA = UUID.randomUUID();
        UUID claimerB = UUID.randomUUID();
        UUID spotId = createdSpotId(owner);

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CyclicBarrier start = new CyclicBarrier(2);
        CountDownLatch done = new CountDownLatch(2);
        try {
            Future<Integer> a = pool.submit(() -> {
                start.await(10, TimeUnit.SECONDS);
                int status = claim(claimerA, spotId, UUID.randomUUID().toString())
                        .andReturn()
                        .getResponse()
                        .getStatus();
                done.countDown();
                return status;
            });
            Future<Integer> b = pool.submit(() -> {
                start.await(10, TimeUnit.SECONDS);
                int status = claim(claimerB, spotId, UUID.randomUUID().toString())
                        .andReturn()
                        .getResponse()
                        .getStatus();
                done.countDown();
                return status;
            });

            assertThat(done.await(30, TimeUnit.SECONDS)).isTrue();
            int statusA = a.get(5, TimeUnit.SECONDS);
            int statusB = b.get(5, TimeUnit.SECONDS);
            assertThat(List.of(statusA, statusB)).contains(200);
            assertThat(statusA == 200 && statusB == 200).isFalse();

            assertThat(jdbc.queryForObject(
                            "SELECT status FROM parking_spots WHERE id = ?", String.class, spotId))
                    .isEqualTo("FILLED");
            assertThat(jdbc.queryForObject(
                            """
                            SELECT count(*) FROM parking_sessions
                            WHERE status = 'ACTIVE' AND parking_source = 'COMMUNITY'
                            """,
                            Integer.class))
                    .isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    private MvcResult create(UUID userId, String key, String body) throws Exception {
        return mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn();
    }

    private UUID createdSpotId(UUID owner) throws Exception {
        MvcResult result = create(
                owner, UUID.randomUUID().toString(), createBody(UUID.randomUUID(), "task08-setup"));
        UUID spotId = UUID.fromString(com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.id"));
        parking.applyAiValidationResult(spotId, "PASSED", List.of(), UUID.randomUUID(), java.time.Instant.now());
        return spotId;
    }

    private org.springframework.test.web.servlet.ResultActions claim(
            UUID userId, UUID spotId, String key) throws Exception {
        return mockMvc.perform(authenticated(
                        post("/api/v1/parking/spots/{spotId}/claim", spotId), userId)
                .header("Idempotency-Key", key));
    }

    private org.springframework.test.web.servlet.ResultActions verify(
            UUID userId, UUID spotId, String key, String result) throws Exception {
        return mockMvc.perform(authenticated(
                        post("/api/v1/parking/spots/{spotId}/verify", spotId), userId)
                .header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"result\":\"" + result + "\"}"));
    }

    private MockHttpServletRequestBuilder authenticated(
            MockHttpServletRequestBuilder request, UUID userId) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET).header("X-User-Id", userId);
    }

    private String createBody(UUID mediaId, String description) throws Exception {
        return objectMapper.writeValueAsString(Map.of(
                "mediaId", mediaId,
                "latitude", 41.0082,
                "longitude", 28.9784,
                "description", description,
                "manualLocationEdited", false,
                "suitableVehicleTypes", new String[] {"SEDAN"},
                "parkingContext", "STREET_PARKING",
                "legalStatus", "LEGAL",
                "violationReasons", new String[0]));
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Long.class);
    }
}
