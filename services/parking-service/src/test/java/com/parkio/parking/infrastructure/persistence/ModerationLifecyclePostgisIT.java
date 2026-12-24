package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.parking.application.DecisionAuthorityApplicationService;
import com.parkio.parking.application.DecisionShadowOrchestrator;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.UnexpiredSpots;
import com.parkio.parking.application.command.CreateSpotCommand;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.infrastructure.messaging.AiValidationEventsKafkaConsumer;
import com.parkio.parking.infrastructure.messaging.ModerationActionsKafkaConsumer;
import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotEntity;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Verifies the moderation lifecycle against real PostgreSQL — the only place the V16
 * migration, its partial index and the {@code FOR UPDATE SKIP LOCKED} claim queries
 * actually execute (unit tests run on H2 with Flyway disabled).
 *
 * <p>The invariant under test is the one the defect violated: a spot's advertised lifetime
 * is never consumed while it waits on moderation, and it starts exactly once, at publication.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ModerationLifecyclePostgisIT {

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_parking_lifecycle_it")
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
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        // Short windows so the timeout/retry paths are reachable without sleeping.
        registry.add("parkio.parking.moderation.validation-timeout", () -> "1ms");
        registry.add("parkio.parking.moderation.validation-retry-backoff", () -> "1ms");
        registry.add("parkio.parking.moderation.max-validation-attempts", () -> "2");
        registry.add("parkio.parking.moderation.review-timeout", () -> "1ms");
        registry.add("parkio.parking.moderation.max-publishable-age", () -> "30m");
        registry.add("parkio.parking.moderation.active-duration", () -> "10m");
    }

    @Autowired
    private ParkingApplicationService parking;

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private ParkingSpotJpaRepository spotJpa;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ModerationPolicy moderationPolicy;

    @Autowired
    private DecisionAuthorityApplicationService authority;

    @Autowired
    private DecisionShadowOrchestrator decisionShadow;

    @Autowired
    private MeterRegistry meterRegistry;

    /** Media readiness is a cross-service HTTP call; the lifecycle under test is local. */
    @MockitoBean
    private MediaReadinessPort mediaReadiness;

    @BeforeEach
    void clearSpots() {
        jdbc.update("DELETE FROM trust_snapshot");
        jdbc.update("DELETE FROM trust_ledger");
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_spots");
    }

    @Test
    void migrationAddsLifecycleColumnsAndThePartialTimeoutIndex() {
        assertThat(jdbc.queryForObject(
                """
                SELECT count(*) FROM information_schema.columns
                WHERE table_name = 'parking_spots'
                  AND column_name IN ('activated_at', 'moderation_deadline_at',
                                      'moderation_attempts', 'moderation_decided_at',
                                      'moderation_request_id')
                """,
                Integer.class))
                .isEqualTo(5);
        assertThat(jdbc.queryForObject(
                """
                SELECT is_nullable FROM information_schema.columns
                WHERE table_name = 'parking_spots' AND column_name = 'expires_at'
                """,
                String.class))
                .isEqualTo("YES");
        assertThat(jdbc.queryForObject(
                """
                SELECT is_nullable FROM information_schema.columns
                WHERE table_name = 'parking_spots' AND column_name = 'moderation_deadline_at'
                """,
                String.class))
                .isEqualTo("NO");
        assertThat(jdbc.queryForObject(
                """
                SELECT indexdef FROM pg_indexes
                WHERE tablename = 'parking_spots'
                  AND indexname = 'idx_parking_spots_moderation_deadline'
                """,
                String.class))
                .contains("PENDING_VALIDATION")
                .contains("PENDING_REVIEW");
    }

    @Test
    void pendingSpotHasNullExpiresAtAndSurvivesExpiryBatch() {
        ParkingSpot created = parking.createSpot(command());

        assertThat(reload(created.id()).expiresAt()).isNull();
        assertThat(reload(created.id()).activatedAt()).isNull();
        assertThat(jdbc.queryForObject(
                "SELECT expires_at FROM parking_spots WHERE id = ?",
                Instant.class, created.id()))
                .isNull();

        // The expiry batch must not see a pending spot however long it has waited.
        assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isZero();
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
    }

    @Test
    void pendingSpotKeepsItsFullLifetimeOnFreshApproval() {
        ParkingSpot created = parking.createSpot(command());

        parking.applyAiValidationResult(created.id(), "PASSED", List.of(),
                UUID.randomUUID(), Instant.now());

        ParkingSpot published = reload(created.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.activatedAt()).isNotNull();
        // The full advertised window is granted from publication, not from submission.
        assertThat(published.expiresAt()).isAfter(published.activatedAt());
        assertThat(expiredBeforeApprovedRows()).isZero();
    }

    @Test
    void approvalPastMaxPublishableAgeFailsAsStaleOnRealPostgres() {
        ParkingSpot created = parking.createSpot(command());
        Instant staleCreatedAt = Instant.now().minusSeconds(31 * 60);
        jdbc.update("UPDATE parking_spots SET created_at = ? WHERE id = ?",
                java.sql.Timestamp.from(staleCreatedAt), created.id());

        parking.applyAiValidationResult(created.id(), "PASSED", List.of(),
                UUID.randomUUID(), Instant.now());

        ParkingSpot failed = reload(created.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.activatedAt()).isNull();
        assertThat(failed.expiresAt()).isNull();
        assertThat(outboxEventTypes()).contains("ParkingSpotReviewFailed");
    }

    @Test
    void historicalExpiredFromPendingIsNotAutoRescuedByV16Semantics() {
        // Seed the exact signature the old V16 rescue targeted. V16 no longer mutates
        // these automatically — they stay EXPIRED until the ops remediation script runs.
        UUID id = UUID.randomUUID();
        Instant createdAt = Instant.now().minusSeconds(3600);
        Instant expiredAt = Instant.now().minusSeconds(3000);
        insertRawSpot(id, "EXPIRED", createdAt, expiredAt, null);
        jdbc.update("""
                INSERT INTO parking_spot_status_history
                    (id, spot_id, previous_status, new_status, reason, created_at)
                VALUES (?, ?, 'PENDING_VALIDATION', 'EXPIRED', 'EXPIRED', ?)
                """,
                UUID.randomUUID(), id, java.sql.Timestamp.from(expiredAt));

        int rescueCandidates = jdbc.queryForObject("""
                SELECT count(*) FROM parking_spots s
                 WHERE s.status = 'EXPIRED'
                   AND EXISTS (
                       SELECT 1 FROM parking_spot_status_history h
                        WHERE h.spot_id = s.id
                          AND h.new_status = 'EXPIRED'
                          AND h.previous_status IN ('PENDING_VALIDATION', 'PENDING_REVIEW')
                   )
                """, Integer.class);

        assertThat(rescueCandidates).isEqualTo(1);
        assertThat(reload(id).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        // Approval must not resurrect a terminal EXPIRED row.
        parking.approveSpotByModerator(id, UUID.randomUUID(), Instant.now());
        assertThat(reload(id).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
    }

    @Test
    void overdueValidationIsClaimedRetriedThenFailedTerminally() {
        ParkingSpot created = parking.createSpot(command());

        // maxValidationAttempts=2 → two retries then terminal failure. Each step waits
        // until wall-clock is strictly past the stored deadline so a 1ms IT window cannot
        // silently no-op when processModerationTimeouts is called in a tight loop.
        processOneOverdueTimeout(created.id(), 0);
        processOneOverdueTimeout(created.id(), 1);
        assertThat(reload(created.id()).moderationAttempts()).isEqualTo(2);
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);

        processOneOverdueTimeout(created.id(), 2);
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);

        // Retry requests and the terminal failure both travel through the outbox — the
        // event-driven path is preserved, no service is called directly.
        assertThat(outboxEventTypes())
                .contains("ParkingSpotModerationRetryRequested", "ParkingSpotReviewFailed");
    }

    @Test
    void reviewFailedSpotCannotBeResurrectedByALaterVerdict() {
        ParkingSpot created = parking.createSpot(command());
        drivePendingValidationToReviewFailed(created.id());

        parking.approveSpotByModerator(created.id(), UUID.randomUUID(), Instant.now());
        parking.applyAiValidationResult(created.id(), "PASSED", List.of(),
                UUID.randomUUID(), Instant.now());

        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
    }

    /**
     * Proves the native claim SQL bound against real PostgreSQL timestamps — not domain
     * helpers and not a wall-clock wait past the deadline. Three isolated pending rows share
     * one query clock {@code now}:
     * <ul>
     *   <li>{@code deadline < now} — overdue, must be claimed</li>
     *   <li>{@code deadline == now} — overdue under domain {@code now >= deadline}; requires {@code <=}</li>
     *   <li>{@code deadline > now} — not yet due, must not be claimed</li>
     * </ul>
     * An exclusive {@code <} (previous predicate) leaves the exact-deadline row unclaimable.
     */
    @Test
    @Transactional
    void claimQueryIncludesExactDeadlineAndExcludesFutureDeadline() {
        Instant now = Instant.parse("2026-09-18T12:00:00.000Z");
        Instant deadlinePast = now.minus(1, ChronoUnit.MILLIS);
        Instant deadlineExact = now;
        Instant deadlineFuture = now.plus(1, ChronoUnit.MILLIS);

        UUID idPast = UUID.randomUUID();
        UUID idExact = UUID.randomUUID();
        UUID idFuture = UUID.randomUUID();
        UUID idActiveNoise = UUID.randomUUID();

        insertPendingWithDeadline(idPast, deadlinePast);
        insertPendingWithDeadline(idExact, deadlineExact);
        insertPendingWithDeadline(idFuture, deadlineFuture);
        // Unrelated eligibility: ACTIVE must never be claimed by the moderation timeout query.
        insertRawSpot(idActiveNoise, "ACTIVE", now.minusSeconds(60), now.plusSeconds(600), now.minusSeconds(60));
        jdbc.update("UPDATE parking_spots SET moderation_deadline_at = ? WHERE id = ?",
                java.sql.Timestamp.from(deadlinePast), idActiveNoise);

        // Every row here is younger than max-publishable-age, so only the deadline decides.
        List<UUID> claimed = claimIds(now, now.minus(30, ChronoUnit.MINUTES), 100);

        assertThat(claimed)
                .as("repository claim at now=%s (SQL moderation_deadline_at <= :now)", now)
                .containsExactlyInAnyOrder(idPast, idExact)
                .doesNotContain(idFuture, idActiveNoise);

        // Old exclusive predicate: exact deadline is NOT eligible (regression witness).
        List<UUID> oldExclusive = jdbc.queryForList(
                """
                SELECT id FROM parking_spots
                WHERE status IN ('PENDING_VALIDATION', 'PENDING_REVIEW')
                  AND moderation_deadline_at < ?
                ORDER BY moderation_deadline_at
                """,
                UUID.class,
                java.sql.Timestamp.from(now));
        assertThat(oldExclusive)
                .as("old predicate < leaves exact-deadline unclaimable")
                .containsExactly(idPast)
                .doesNotContain(idExact, idFuture);

        // Closed bound matching the repository / domain contract.
        List<UUID> closedBound = jdbc.queryForList(
                """
                SELECT id FROM parking_spots
                WHERE status IN ('PENDING_VALIDATION', 'PENDING_REVIEW')
                  AND moderation_deadline_at <= ?
                ORDER BY moderation_deadline_at
                """,
                UUID.class,
                java.sql.Timestamp.from(now));
        assertThat(closedBound)
                .as("closed predicate <= matches repository")
                .containsExactlyInAnyOrder(idPast, idExact)
                .doesNotContain(idFuture);
    }

    /**
     * The claim also selects pending spots that can no longer be published, by age alone and
     * with no lower age bound, oldest first (#807): rows the earlier SLA path kept re-arming
     * (a deadline in the future) are claimed however old they are, while a spot just younger
     * than {@code max-publishable-age} and decided spots are not.
     */
    @Test
    @Transactional
    void claimQuerySelectsUnpublishableSpotsByAgeOldestFirst() {
        Instant now = Instant.parse("2026-09-18T12:00:00.000Z");
        Instant cutoff = now.minus(30, ChronoUnit.MINUTES);
        Instant futureDeadline = now.plus(10, ChronoUnit.MINUTES);

        UUID ancient = UUID.randomUUID();
        UUID monthsOld = UUID.randomUUID();
        UUID atAge = UUID.randomUUID();
        UUID justYounger = UUID.randomUUID();
        UUID oldActive = UUID.randomUUID();
        UUID oldFailed = UUID.randomUUID();
        insertPending(monthsOld, "PENDING_REVIEW", now.minus(72, ChronoUnit.DAYS), futureDeadline);
        insertPending(justYounger, "PENDING_REVIEW", cutoff.plusMillis(1), futureDeadline);
        insertPending(ancient, "PENDING_REVIEW", now.minus(400, ChronoUnit.DAYS), futureDeadline);
        insertPending(atAge, "PENDING_VALIDATION", cutoff, futureDeadline);
        insertRawSpot(oldActive, "ACTIVE", now.minus(90, ChronoUnit.DAYS),
                now.minus(89, ChronoUnit.DAYS), now.minus(90, ChronoUnit.DAYS));
        insertRawSpot(oldFailed, "REVIEW_FAILED", now.minus(90, ChronoUnit.DAYS), null, null);

        assertThat(claimIds(now, cutoff, 100)).containsExactly(ancient, monthsOld, atAge);
        assertThat(claimIds(now, cutoff, 2)).containsExactly(ancient, monthsOld);
    }

    @Test
    void stuckReviewFailsOnTheFirstJobRunAndLateVerdictsAreAcknowledgedWithoutEffect() throws Exception {
        UUID id = UUID.randomUUID();
        Instant now = Instant.now();
        Instant createdAt = now.minus(72, ChronoUnit.DAYS);
        // As the earlier SLA path left it: breached long ago, deadline re-armed into the future.
        insertPending(id, "PENDING_REVIEW", createdAt, now.plus(10, ChronoUnit.MINUTES));
        jdbc.update("UPDATE parking_spots SET review_sla_breached_at = ?, moderation_decided_at = ? WHERE id = ?",
                java.sql.Timestamp.from(createdAt.plus(15, ChronoUnit.MINUTES)),
                java.sql.Timestamp.from(createdAt.plusSeconds(10)), id);

        assertThat(parking.processModerationTimeouts(100)).isEqualTo(1);

        ParkingSpot failed = reload(id);
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.activatedAt()).isNull();
        assertThat(failed.expiresAt()).isNull();
        assertThat(historyReasons(id)).containsExactly("STALE_BEFORE_PUBLICATION");
        assertThat(outboxEventTypes()).containsExactly("ParkingSpotReviewFailed");
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM outcome_evaluation_triggers WHERE parking_spot_id = ? "
                        + "AND trigger_type = 'REVIEW_FAILURE'",
                Integer.class, id))
                .isEqualTo(1);

        // Late verdicts through the real consumers: claimed in the inbox, acknowledged, not applied.
        ObjectMapper objectMapper = new ObjectMapper()
                .registerModule(new JavaTimeModule())
                .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
        Acknowledgment ack = mock(Acknowledgment.class);
        UUID approvalEventId = UUID.randomUUID();
        UUID aiEventId = UUID.randomUUID();
        new ModerationActionsKafkaConsumer(parking, jdbc, objectMapper, Clock.systemUTC())
                .onMessage(lateVerdict(objectMapper, approvalEventId, "ParkingSpotApprovedByModerator",
                                moderatorApprovalPayload(objectMapper, approvalEventId, id)),
                        "ParkingSpotApprovedByModerator", null, ack);
        new AiValidationEventsKafkaConsumer(authority, jdbc, objectMapper, Clock.systemUTC(), decisionShadow)
                .onMessage(lateVerdict(objectMapper, aiEventId, "AiValidationCompleted",
                                aiPassedPayload(objectMapper, aiEventId, id, failed.mediaId())),
                        "AiValidationCompleted", null, ack);

        verify(ack, times(2)).acknowledge();
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM inbox_events WHERE id IN (?, ?)", Integer.class, approvalEventId, aiEventId))
                .isEqualTo(2);
        ParkingSpot unchanged = reload(id);
        assertThat(unchanged.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(unchanged.activatedAt()).isNull();
        assertThat(unchanged.moderationDecidedAt()).isEqualTo(failed.moderationDecidedAt());
        assertThat(historyReasons(id)).containsExactly("STALE_BEFORE_PUBLICATION");
        assertThat(outboxEventTypes()).containsExactly("ParkingSpotReviewFailed");

        // Idempotent: the next run has nothing left to fail.
        assertThat(parking.processModerationTimeouts(100)).isZero();
    }

    /**
     * A pending row the domain cannot load (account erasure sets {@code media_id} to NULL on a
     * spot that was still pending) used to fail the whole batch, so no spot behind it could
     * ever fail. Each spot now runs in its own transaction: that row rolls back alone, stays
     * pending and is counted, and the rest of the batch goes on.
     */
    @Test
    void anUnloadablePendingRowDoesNotStopTheRestOfTheBatch() {
        Instant now = Instant.now();
        UUID erased = UUID.randomUUID();
        UUID stale = UUID.randomUUID();
        // Oldest first, so the broken row heads the batch.
        insertPending(erased, "PENDING_REVIEW", now.minus(90, ChronoUnit.DAYS), now.plus(10, ChronoUnit.MINUTES));
        insertPending(stale, "PENDING_REVIEW", now.minus(72, ChronoUnit.DAYS), now.plus(10, ChronoUnit.MINUTES));
        jdbc.update("UPDATE parking_spots SET media_id = NULL WHERE id = ?", erased);
        assertThatThrownBy(() -> spots.findById(erased)).isInstanceOf(NullPointerException.class);
        double skippedBefore = timeoutSkips();

        assertThat(parking.processModerationTimeouts(100)).isEqualTo(1);

        assertThat(reload(stale).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(historyReasons(stale)).containsExactly("STALE_BEFORE_PUBLICATION");
        assertThat(outboxEventTypes()).containsExactly("ParkingSpotReviewFailed");
        assertThat(jdbc.queryForObject("SELECT status FROM parking_spots WHERE id = ?", String.class, erased))
                .isEqualTo("PENDING_REVIEW");
        assertThat(historyReasons(erased)).isEmpty();
        assertThat(timeoutSkips()).isEqualTo(skippedBefore + 1);

        // Its lock ended with its transaction: every run tries the row again and skips it again,
        // and the failed spot is not touched twice.
        assertThat(parking.processModerationTimeouts(100)).isZero();
        assertThat(timeoutSkips()).isEqualTo(skippedBefore + 2);
        assertThat(outboxEventTypes()).containsExactly("ParkingSpotReviewFailed");
    }

    @Test
    void verdictLoadedBeforeTheJobFailedTheSpotCannotOverwriteIt() {
        ParkingSpot created = parking.createSpot(command());
        parking.applyAiValidationResult(created.id(), "WARNING", List.of(), UUID.randomUUID(), Instant.now());
        // A consumer read the spot while it could still be published...
        ParkingSpot staleCopy = reload(created.id());
        // ...then the spot reached max-publishable-age and the job failed it.
        jdbc.update("UPDATE parking_spots SET created_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minus(31, ChronoUnit.MINUTES)), created.id());
        assertThat(parking.processModerationTimeouts(100)).isEqualTo(1);
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);

        assertThat(staleCopy.applyModeratorApproval(Instant.now(), moderationPolicy)).isTrue();
        assertThatThrownBy(() -> spots.save(staleCopy)).isInstanceOf(OptimisticLockingFailureException.class);

        ParkingSpot after = reload(created.id());
        assertThat(after.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(after.activatedAt()).isNull();
        assertThat(outboxEventTypes()).doesNotContain("ParkingSpotActivated");
    }

    @Test
    void duplicateVerdictsDoNotRestartTheLifetime() {
        ParkingSpot created = parking.createSpot(command());
        parking.applyAiValidationResult(created.id(), "PASSED", List.of(),
                UUID.randomUUID(), Instant.now());
        Instant firstExpiry = reload(created.id()).expiresAt();
        Instant firstActivation = reload(created.id()).activatedAt();

        parking.applyAiValidationResult(created.id(), "PASSED", List.of(),
                UUID.randomUUID(), Instant.now());
        parking.approveSpotByModerator(created.id(), UUID.randomUUID(), Instant.now());

        assertThat(reload(created.id()).expiresAt()).isEqualTo(firstExpiry);
        assertThat(reload(created.id()).activatedAt()).isEqualTo(firstActivation);
    }

    @Test
    void moderatorApprovalSharesPublicationPathWithAiApproval() {
        ParkingSpot created = parking.createSpot(command());
        parking.applyAiValidationResult(created.id(), "WARNING", List.of(),
                UUID.randomUUID(), Instant.now());
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        assertThat(reload(created.id()).expiresAt()).isNull();

        Instant approvedAt = Instant.now();
        parking.approveSpotByModerator(created.id(), UUID.randomUUID(), approvedAt);

        ParkingSpot published = reload(created.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.activatedAt()).isNotNull();
        assertThat(published.expiresAt()).isAfter(published.activatedAt());
        assertThat(outboxEventTypes()).contains("ParkingSpotActivated");
    }

    /**
     * The owner-facing event as it is stored for the relay. A case decision that takes down a
     * published spot leaves neither the moderator nor the moderator's note in it.
     */
    @Test
    void moderatorRejectionStoresTheOwnerFacingEventWithoutTheModeratorOrTheNote() throws Exception {
        ParkingSpot created = parking.createSpot(command());
        parking.applyAiValidationResult(created.id(), "PASSED", List.of(), UUID.randomUUID(), Instant.now());
        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        jdbc.update("DELETE FROM outbox_events");
        UUID moderator = UUID.randomUUID();
        String note = "note for moderators only";

        parking.rejectSpotByModerator(created.id(), UUID.randomUUID(), Instant.now(), moderator, note);

        assertThat(reload(created.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
        Map<String, Object> row = jdbc.queryForMap(
                "SELECT event_type, aggregate_type, aggregate_id, payload FROM outbox_events");
        assertThat(row.get("event_type")).isEqualTo("ParkingSpotRejectionApplied");
        assertThat(row.get("aggregate_type")).isEqualTo("ParkingSpot");
        assertThat(row.get("aggregate_id")).isEqualTo(created.id());
        String stored = (String) row.get("payload");
        JsonNode payload = new ObjectMapper().readTree(stored);
        assertThat(payload.fieldNames()).toIterable().containsExactly(
                "eventId", "parkingSpotId", "ownerUserId", "source", "reasonCode", "occurredAt",
                "appliedAfterEnd", "wasPublished");
        // A published spot rejected while it was live: charged (wasPublished), not a late confirmation.
        assertThat(payload.get("wasPublished").asBoolean()).isTrue();
        assertThat(payload.get("appliedAfterEnd").asBoolean()).isFalse();
        assertThat(payload.get("wasPublished").isBoolean()).isTrue();
        assertThat(payload.get("appliedAfterEnd").isBoolean()).isTrue();
        assertThat(payload.get("parkingSpotId").asText()).isEqualTo(created.id().toString());
        assertThat(payload.get("ownerUserId").asText()).isEqualTo(created.ownerUserId().toString());
        assertThat(payload.get("source").asText()).isEqualTo("MODERATOR");
        assertThat(payload.get("reasonCode").asText()).isEqualTo("MANUAL_MODERATOR_REJECTION");
        assertThat(Instant.parse(payload.get("occurredAt").asText())).isNotNull();
        assertThat(stored).doesNotContain(moderator.toString()).doesNotContain(note);
    }

    /**
     * The review queue (#808) on real PostgreSQL: only spots in review that can still be
     * published, oldest submission first; a row without a photo is left out instead of failing
     * the list, and a row past the age never takes a fresh spot's place.
     */
    @Test
    void reviewQueueListsPublishableSpotsInReviewOldestFirstOnRealPostgres() {
        Instant now = Instant.now();
        UUID tooOld = UUID.randomUUID();
        UUID noPhoto = UUID.randomUUID();
        UUID older = UUID.randomUUID();
        UUID newer = UUID.randomUUID();
        UUID validating = UUID.randomUUID();
        insertPending(tooOld, "PENDING_REVIEW", now.minus(72, ChronoUnit.DAYS), now.plus(10, ChronoUnit.MINUTES));
        insertPending(noPhoto, "PENDING_REVIEW", now.minus(20, ChronoUnit.MINUTES), now.plus(10, ChronoUnit.MINUTES));
        jdbc.update("UPDATE parking_spots SET media_id = NULL WHERE id = ?", noPhoto);
        insertPending(newer, "PENDING_REVIEW", now.minus(5, ChronoUnit.MINUTES), now.plus(10, ChronoUnit.MINUTES));
        insertPending(older, "PENDING_REVIEW", now.minus(15, ChronoUnit.MINUTES), now.plus(10, ChronoUnit.MINUTES));
        insertPending(validating, "PENDING_VALIDATION", now.minus(1, ChronoUnit.MINUTES), now.plus(1, ChronoUnit.MINUTES));

        List<UUID> queue = spots.findAwaitingReview(moderationPolicy.unpublishableCreatedAtOrBefore(now), 1)
                .stream().map(ParkingSpot::id).toList();
        List<UUID> all = parking.listSpotsAwaitingReview(UUID.randomUUID(), true).stream().map(item -> item.spot().id()).toList();

        assertThat(queue).containsExactly(older);
        assertThat(all).containsExactly(older, newer);
    }

    private void insertPendingWithDeadline(UUID id, Instant deadline) {
        insertPending(id, "PENDING_VALIDATION", deadline.minusSeconds(30), deadline);
    }

    private void insertPending(UUID id, String status, Instant createdAt, Instant deadline) {
        insertRawSpot(id, status, createdAt, null, null);
        jdbc.update("UPDATE parking_spots SET moderation_deadline_at = ? WHERE id = ?",
                java.sql.Timestamp.from(deadline), id);
    }

    private List<UUID> claimIds(Instant now, Instant unpublishableCreatedAtOrBefore, int batchSize) {
        return spotJpa.findModerationTimeoutCandidates(now, unpublishableCreatedAtOrBefore, batchSize).stream()
                .map(ParkingSpotEntity::getId)
                .collect(Collectors.toList());
    }

    private List<String> historyReasons(UUID spotId) {
        return jdbc.queryForList(
                "SELECT reason FROM parking_spot_status_history WHERE spot_id = ? ORDER BY created_at",
                String.class, spotId);
    }

    private static ObjectNode moderatorApprovalPayload(ObjectMapper objectMapper, UUID eventId, UUID spotId) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("moderatorUserId", UUID.randomUUID().toString());
        return payload;
    }

    private static ObjectNode aiPassedPayload(
            ObjectMapper objectMapper, UUID eventId, UUID spotId, UUID mediaId) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("mediaId", mediaId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("status", "PASSED");
        payload.putArray("detectedRiskTypes");
        return payload;
    }

    private static ConsumerRecord<String, String> lateVerdict(
            ObjectMapper objectMapper, UUID eventId, String eventType, ObjectNode payload) throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", payload.get("parkingSpotId").asText());
        envelope.put("occurredAt", Instant.now().toString());
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("late-verdict", 0, 0L, eventId.toString(),
                objectMapper.writeValueAsString(envelope));
    }

    private void insertRawSpot(UUID id, String status, Instant createdAt, Instant expiresAt,
                               Instant activatedAt) {
        jdbc.update("""
                INSERT INTO parking_spots (
                    id, owner_user_id, media_id, latitude, longitude, location,
                    address_text, description, manual_location_edited, suitable_vehicle_types,
                    parking_context, legal_status, violation_reasons, status,
                    confidence_score, verification_count, filled_report_count,
                    expires_at, created_at, updated_at, version,
                    activated_at, moderation_deadline_at, moderation_attempts
                ) VALUES (
                    ?, ?, ?, 41.0082, 28.9784,
                    ST_SetSRID(ST_MakePoint(28.9784, 41.0082), 4326)::geography,
                    'IT', null, false, 'SEDAN', 'STREET_PARKING', 'LEGAL', '',
                    ?, 1.0, 0, 0, ?, ?, ?, 0, ?, ?, 0
                )
                """,
                id, UUID.randomUUID(), UUID.randomUUID(), status,
                expiresAt == null ? null : java.sql.Timestamp.from(expiresAt),
                java.sql.Timestamp.from(createdAt),
                java.sql.Timestamp.from(createdAt),
                activatedAt == null ? null : java.sql.Timestamp.from(activatedAt),
                java.sql.Timestamp.from(createdAt));
    }

    private ParkingSpot reload(UUID spotId) {
        return spots.findById(spotId).orElseThrow();
    }

    /**
     * maxValidationAttempts=2 → two retries + one terminal failure. Must not ignore a
     * zero-handled processModerationTimeouts call: under 1ms IT windows a tight loop can
     * race the extended deadline (and the claim query's exclusive bound) and leave the
     * spot still PENDING_VALIDATION.
     */
    private void drivePendingValidationToReviewFailed(UUID spotId) {
        for (int step = 0; step < 3; step++) {
            processOneOverdueTimeout(spotId, step);
        }
        assertThat(reload(spotId).status())
                .as("after retries exhausted")
                .isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
    }

    private void processOneOverdueTimeout(UUID spotId, int step) {
        ParkingSpot before = reload(spotId);
        awaitStrictlyPast(before.moderationDeadlineAt(), step);
        int handled = parking.processModerationTimeouts(100);
        ParkingSpot after = reload(spotId);
        assertThat(handled)
                .as("timeout step %s expected one claim; status=%s attempts=%s deadline=%s now=%s",
                        step, after.status(), after.moderationAttempts(),
                        after.moderationDeadlineAt(), Instant.now())
                .isEqualTo(1);
    }

    /** Condition-based wait: wall clock must pass {@code deadline} (bounded, no fixed sleep). */
    private static void awaitStrictlyPast(Instant deadline, int step) {
        Instant giveUp = Instant.now().plusSeconds(3);
        while (!Instant.now().isAfter(deadline)) {
            if (Instant.now().isAfter(giveUp)) {
                throw new AssertionError("wall clock did not pass deadline=" + deadline
                        + " within 3s at step " + step + "; now=" + Instant.now());
            }
            try {
                Thread.sleep(2L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("interrupted waiting past deadline at step " + step, e);
            }
        }
    }

    private int expiredBeforeApprovedRows() {
        Integer count = jdbc.queryForObject(
                "SELECT count(*) FROM parking_spots WHERE status = 'EXPIRED' AND activated_at IS NULL",
                Integer.class);
        return count == null ? 0 : count;
    }

    private double timeoutSkips() {
        return meterRegistry.get("parkio.parking.moderation.timeout.job.skipped.count").counter().count();
    }

    private List<String> outboxEventTypes() {
        return jdbc.queryForList("SELECT event_type FROM outbox_events", String.class);
    }

    private static CreateSpotCommand command() {
        return new CreateSpotCommand(UUID.randomUUID(), UUID.randomUUID(), 41.0082, 28.9784,
                "Lifecycle IT", null, false, Set.of(VehicleType.SEDAN),
                ParkingContext.STREET_PARKING, LegalStatus.LEGAL, Set.of());
    }
}
