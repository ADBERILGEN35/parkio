package com.parkio.parking.infrastructure.persistence.trust;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.TrustShadowApplicationService;
import com.parkio.parking.application.TrustShadowRowProcessor;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.TrustLedgerPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.TrustSnapshotReadPort;
import com.parkio.parking.application.port.TrustSnapshotWritePort;
import com.parkio.parking.application.port.ValidatedOutcomeForTrustReadPort;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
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
import com.parkio.parking.trust.TrustDomain;
import com.parkio.parking.trust.TrustLedgerEntry;
import com.parkio.parking.trust.TrustReplayer;
import com.parkio.parking.trust.TrustSnapshot;
import com.parkio.parking.trust.TrustSubject;
import com.parkio.parking.trust.TrustSubjectType;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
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
import org.testcontainers.utility.DockerImageName;

/**
 * Owner decision D-C2 (PKTRUST-07): under {@code trust-policy-v2} each spot counts once, by its latest
 * evidence, and a moderator's rejection is its last word. Selected by
 * {@code parkio.lifecycle.trust-shadow.policy-version}; switching makes the job evaluate every evidence
 * outcome again under v2.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class TrustShadowPolicyV2PostgresIT {

    private static final String V1 = "trust-policy-v1";
    private static final String V2 = "trust-policy-v2";

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_trust_policy_v2_it")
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
        registry.add("parkio.lifecycle.outcome-validation.enabled", () -> "false");
        registry.add("parkio.lifecycle.trust-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.trust-shadow.policy-version", () -> V2);
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private OutcomeHistoryPort outcomeHistory;

    @Autowired
    private TrustShadowRowProcessor processor;

    @Autowired
    private ValidatedOutcomeForTrustReadPort outcomes;

    @Autowired
    private TrustLedgerPort ledger;

    @Autowired
    private TrustSnapshotReadPort snapshots;

    @Autowired
    private TrustSnapshotWritePort snapshotWrites;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @BeforeEach
    void cleanDatabase() {
        jdbc.update("DELETE FROM trust_snapshot");
        jdbc.update("DELETE FROM trust_ledger");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM parking_spots");
    }

    /**
     * The audit's case: every verification of one spot left a CONFIRMED_CORRECT row and each counted in
     * full, so one popular spot made a reporter HIGH_CONFIDENCE. Under v2 the rows of a spot fold to the
     * mass of its latest evidence, and each spot counts once.
     */
    @Test
    void outcomeRowsOfOneSpotFoldToTheMassOfItsLatestEvidence() {
        UUID reporter = reporter();
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        UUID popular = spot(reporter, at);
        append(popular, OutcomeClassification.LIKELY_CORRECT, OutcomeReason.SINGLE_AVAILABLE_VERIFICATION, 80, at);
        for (int verification = 1; verification <= 7; verification++) {
            append(popular, OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                    at.plus(Duration.ofMinutes(verification)));
        }
        UUID claimed = spot(reporter, at);
        append(claimed, OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95,
                at.plus(Duration.ofMinutes(30)));

        assertThat(runOnce()).hasSize(9).containsOnly(TrustShadowProcessingResult.Status.APPENDED);

        TrustSnapshot snapshot = snapshot(reporter);
        assertThat(snapshot.trustPolicyVersion()).isEqualTo(V2);
        // Two spots, each counted once with a confirmed, direct, high-confidence weight of 1,400.
        assertThat(snapshot.effectiveEvidenceCount()).isEqualTo(2);
        assertThat(snapshot.positiveEvidenceMass()).isEqualTo(2 * 1_400);
        assertThat(snapshot.negativeEvidenceMass()).isZero();
        assertThat(snapshot.level()).isNotEqualTo(TrustSnapshot.Level.HIGH_CONFIDENCE);
        List<TrustLedgerEntry> rows = ledger.findBySubject(subject(reporter));
        assertThat(rows).hasSize(9).allSatisfy(entry -> {
            assertThat(entry.trustPolicyVersion()).isEqualTo(V2);
            assertThat(entry.evidence().evidenceGroupId()).isEqualTo(entry.evidence().parkingSpotId());
            assertThat(new TrustReplayer().replay(entry).identical()).isTrue();
        });
    }

    /** The latest evidence of a spot replaces the earlier one, also when it turns the other way. */
    @Test
    void theLatestEvidenceOfASpotReplacesItsEarlierEvidence() {
        UUID reporter = reporter();
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        UUID spot = spot(reporter, at);
        append(spot, OutcomeClassification.LIKELY_CORRECT, OutcomeReason.SINGLE_AVAILABLE_VERIFICATION, 80, at);
        append(spot, OutcomeClassification.LIKELY_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 80,
                at.plus(Duration.ofMinutes(10)));

        assertThat(runOnce()).containsExactly(
                TrustShadowProcessingResult.Status.APPENDED, TrustShadowProcessingResult.Status.APPENDED);

        TrustSnapshot snapshot = snapshot(reporter);
        assertThat(snapshot.effectiveEvidenceCount()).isEqualTo(1);
        assertThat(snapshot.positiveEvidenceMass()).isZero();
        // 600 for likely incorrect, direct attribution, x0.85 for a confidence of 80.
        assertThat(snapshot.negativeEvidenceMass()).isEqualTo(510);
    }

    /** A moderator's rejection is the last word of its spot: a later outcome does not replace it. */
    @Test
    void aModeratorRejectionIsTheLastWordOfItsSpot() {
        UUID reporter = reporter();
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        UUID spot = spot(reporter, at);
        append(spot, OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.MODERATOR_REJECTION, 95, at);
        append(spot, OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95,
                at.plus(Duration.ofMinutes(10)));

        assertThat(runOnce()).containsExactly(
                TrustShadowProcessingResult.Status.APPENDED, TrustShadowProcessingResult.Status.APPENDED);

        TrustSnapshot snapshot = snapshot(reporter);
        assertThat(snapshot.effectiveEvidenceCount()).isEqualTo(1);
        assertThat(snapshot.positiveEvidenceMass()).isZero();
        assertThat(snapshot.negativeEvidenceMass()).isEqualTo(1_200);
    }

    /**
     * Switching the setting to v2 makes the job evaluate every evidence outcome again: an outcome with
     * only a v1 row is claimed, gets its v2 row, and the snapshot becomes the v2 fold. The v1 rows stay.
     */
    @Test
    void switchingToV2EvaluatesOutcomesThatHaveOnlyV1RowsAgain() {
        UUID reporter = reporter();
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        UUID spot = spot(reporter, at);
        OutcomeHistoryRecord first = append(spot, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, at);
        OutcomeHistoryRecord second = append(spot, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, at.plus(Duration.ofMinutes(5)));
        // What the release before the switch wrote: one v1 row per outcome.
        TrustShadowApplicationService v1 = new TrustShadowApplicationService(
                ledger, snapshots, snapshotWrites, TrustShadowObserverPort.noop(), Clock.systemUTC());
        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            assertThat(v1.process(new ValidatedOutcomeForTrust(first, reporter)).status())
                    .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
            assertThat(v1.process(new ValidatedOutcomeForTrust(second, reporter)).status())
                    .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        });
        assertThat(snapshot(reporter).effectiveEvidenceCount()).isEqualTo(2);

        assertThat(runOnce()).containsExactly(
                TrustShadowProcessingResult.Status.APPENDED, TrustShadowProcessingResult.Status.APPENDED);

        assertThat(ledger.findBySubject(subject(reporter)))
                .extracting(TrustLedgerEntry::trustPolicyVersion)
                .containsExactlyInAnyOrder(V1, V1, V2, V2);
        TrustSnapshot snapshot = snapshot(reporter);
        assertThat(snapshot.trustPolicyVersion()).isEqualTo(V2);
        assertThat(snapshot.effectiveEvidenceCount()).isEqualTo(1);
        assertThat(snapshot.positiveEvidenceMass()).isEqualTo(1_400);
        assertThat(runOnce()).isEmpty();
    }

    private List<TrustShadowProcessingResult.Status> runOnce() {
        return new TransactionTemplate(transactionManager).execute(tick ->
                outcomes.claimPendingReporterOutcomes(50).stream()
                        .map(candidate -> processor.process(candidate).status())
                        .toList());
    }

    private TrustSnapshot snapshot(UUID reporter) {
        return snapshots.findBySubjectAndDomain(subject(reporter), TrustDomain.PARKING_REPORT_ACCURACY).orElseThrow();
    }

    private static TrustSubject subject(UUID reporter) {
        return new TrustSubject(TrustSubjectType.REPORTER, reporter);
    }

    private static UUID reporter() {
        return UUID.fromString("11111111-1111-1111-1111-111111111111");
    }

    private UUID spot(UUID ownerUserId, Instant at) {
        UUID spotId = UUID.randomUUID();
        Instant now = at.minus(Duration.ofHours(2));
        spots.save(new ParkingSpot(
                spotId,
                ownerUserId,
                UUID.randomUUID(),
                41.0082,
                28.9784,
                null,
                null,
                false,
                Set.of(VehicleType.SEDAN),
                ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL,
                Set.of(),
                ParkingSpotStatus.ACTIVE,
                1.0,
                0,
                0,
                now.plus(Duration.ofMinutes(30)),
                now,
                now,
                null,
                now,
                now.plus(Duration.ofHours(24)),
                0,
                now,
                null,
                null));
        return spotId;
    }

    private OutcomeHistoryRecord append(
            UUID spotId, OutcomeClassification classification, OutcomeReason reason, int confidence, Instant at) {
        OutcomeHistoryRecord record = outcomeRecord(spotId, classification, reason, confidence, at);
        outcomeHistory.append(record);
        return record;
    }

    private static OutcomeHistoryRecord outcomeRecord(
            UUID spotId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        Instant publishedAt = evaluatedAt.minus(Duration.ofMinutes(30));
        OutcomePolicyVersion policyVersion = OutcomePolicyVersion.of("outcome-policy-v1");
        OutcomeTimeline timeline = OutcomeTimeline.of(publishedAt, publishedAt.plus(Duration.ofMinutes(10)), List.of());
        OutcomeEvaluation evaluation = new OutcomeEvaluation(
                spotId,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                Set.of(reason),
                timeline,
                Duration.ofMinutes(60),
                false,
                policyVersion,
                evaluatedAt);
        OutcomeSnapshot snapshot = new OutcomeSnapshot(
                new OutcomeEvidence(
                        spotId,
                        ParkingSpotStatus.ACTIVE,
                        publishedAt.minusSeconds(30),
                        publishedAt,
                        publishedAt.plus(Duration.ofMinutes(10)),
                        evaluatedAt,
                        1,
                        0,
                        0.9,
                        timeline),
                new OutcomeEvaluationContext(evaluatedAt, policyVersion, Duration.ofMinutes(10)),
                evaluation);
        return new OutcomeHistoryRecord(
                UUID.randomUUID(),
                UUID.randomUUID(),
                spotId,
                policyVersion,
                "outcome-snapshot-v1",
                OutcomeEvaluationTrigger.PUBLICATION,
                UUID.randomUUID(),
                evaluatedAt,
                evaluatedAt,
                snapshot,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                false,
                Instant.now().truncatedTo(ChronoUnit.MICROS));
    }
}
