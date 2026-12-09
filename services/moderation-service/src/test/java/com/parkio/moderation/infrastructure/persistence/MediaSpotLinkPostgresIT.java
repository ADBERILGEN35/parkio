package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.SpotOwners;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * #821 on the real schema (Flyway V16, Hibernate validate): a media object keeps its spot link, and
 * a media case moved to its spot is stored under the spot. After a re-share of the photo (its first
 * spot failed review, parking-service let the owner share it again) the link follows the new spot.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class MediaSpotLinkPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-03T07:05:05Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_media_spot_it")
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
        registry.add("parkio.gateway.internal-secret",
                () -> "test-only-parkio-gateway-internal-secret-0123456789");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private MediaSpotLinkRepository mediaSpots;

    @Autowired
    private ModerationCaseRepository cases;

    @Autowired
    private SpotReviewFailureRepository failures;

    @Autowired
    private SpotOwners spotOwners;

    @Autowired
    private ModerationApplicationService moderation;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    void aMediaObjectKeepsItsFirstSpot() {
        UUID media = UUID.randomUUID();
        UUID firstSpot = UUID.randomUUID();

        inTransaction(() -> mediaSpots.link(media, firstSpot, NOW));
        inTransaction(() -> mediaSpots.link(media, UUID.randomUUID(), NOW.plusSeconds(1)));

        assertThat(mediaSpots.findSpotOf(media)).contains(firstSpot);
        assertThat(mediaSpots.findSpotOf(UUID.randomUUID())).isEmpty();
    }

    @Test
    void aReshareAfterAFailedReviewMovesTheLinkToTheNewSpot() {
        UUID media = UUID.randomUUID();
        UUID failedSpot = UUID.randomUUID();
        UUID reshared = UUID.randomUUID();
        inTransaction(() -> mediaSpots.link(media, failedSpot, NOW));
        inTransaction(() -> failures.record(failedSpot, "STALE_BEFORE_PUBLICATION", NOW.plusSeconds(60),
                NOW.plusSeconds(60)));

        inTransaction(() -> mediaSpots.link(media, reshared, NOW.plusSeconds(120)));
        assertThat(mediaSpots.findSpotOf(media)).contains(reshared);

        // A late result about the failed spot does not take the photo back.
        inTransaction(() -> mediaSpots.link(media, failedSpot, NOW.plusSeconds(180)));
        assertThat(mediaSpots.findSpotOf(media)).contains(reshared);
    }

    @Test
    void theNewerSpotTakesTheLinkBeforeTheOlderSpotsFailureArrives() {
        UUID media = UUID.randomUUID();
        UUID older = UUID.randomUUID();
        UUID newer = UUID.randomUUID();
        inTransaction(() -> {
            spotOwners.recordOwner(older, UUID.randomUUID(), NOW);
            spotOwners.recordOwner(newer, UUID.randomUUID(), NOW.plusSeconds(600));
        });

        inTransaction(() -> mediaSpots.link(media, older, NOW.plusSeconds(1)));
        inTransaction(() -> mediaSpots.link(media, newer, NOW.plusSeconds(601)));
        assertThat(mediaSpots.findSpotOf(media)).contains(newer);

        inTransaction(() -> mediaSpots.link(media, older, NOW.plusSeconds(700)));
        assertThat(mediaSpots.findSpotOf(media)).contains(newer);
    }

    @Test
    void aKnownNewSpotTakesTheLinkFromAnOldSpotModerationHasNoOwnerFor() {
        UUID media = UUID.randomUUID();
        UUID beforeV20 = UUID.randomUUID();
        UUID reshared = UUID.randomUUID();
        inTransaction(() -> spotOwners.recordOwner(reshared, UUID.randomUUID(), NOW.plusSeconds(600)));

        inTransaction(() -> mediaSpots.link(media, beforeV20, NOW));
        inTransaction(() -> mediaSpots.link(media, reshared, NOW.plusSeconds(601)));
        assertThat(mediaSpots.findSpotOf(media)).contains(reshared);

        // The old spot's late failure, which links its photo again, does not take it back.
        inTransaction(() -> moderation.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                UUID.randomUUID(), beforeV20, media, "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION",
                NOW.plusSeconds(700))));
        assertThat(mediaSpots.findSpotOf(media)).contains(reshared);
    }

    @Test
    void aSpotWhoseReviewFailedNeverTakesTheLink() {
        UUID media = UUID.randomUUID();
        UUID live = UUID.randomUUID();
        UUID failed = UUID.randomUUID();
        inTransaction(() -> {
            spotOwners.recordOwner(live, UUID.randomUUID(), NOW);
            spotOwners.recordOwner(failed, UUID.randomUUID(), NOW.plusSeconds(60));
            failures.record(failed, "AI_RETRIES_EXHAUSTED", NOW.plusSeconds(90), NOW.plusSeconds(90));
        });
        inTransaction(() -> mediaSpots.link(media, live, NOW.plusSeconds(1)));

        inTransaction(() -> mediaSpots.link(media, failed, NOW.plusSeconds(120)));

        assertThat(mediaSpots.findSpotOf(media)).contains(live);
    }

    @Test
    void anUploadResultAfterAReshareOpensItsCaseOnTheNewSpot() {
        UUID media = UUID.randomUUID();
        UUID failedSpot = UUID.randomUUID();
        UUID reshared = UUID.randomUUID();
        inTransaction(() -> moderation.handleAiValidationCompleted(aiResult(media, failedSpot, "PASSED")));
        inTransaction(() -> moderation.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                UUID.randomUUID(), failedSpot, media, "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW.plusSeconds(60))));
        inTransaction(() -> moderation.handleAiValidationCompleted(aiResult(media, reshared, "PASSED")));

        // A revalidation of the upload, with no spot id, arrives after the re-share.
        inTransaction(() -> moderation.handleAiValidationCompleted(aiResult(media, null, "FAILED")));

        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, reshared)).isPresent();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, failedSpot)).isEmpty();
        assertThat(cases.findActiveByTarget(ModerationTargetType.MEDIA, media)).isEmpty();
    }

    @Test
    void aMediaCaseMovedToItsSpotIsStoredUnderTheSpot() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = fromTransaction(() -> cases.save(ModerationCase.open(ModerationTargetType.MEDIA, media, null,
                ModerationReason.NOT_A_PARKING_SPOT, ModerationSeverity.HIGH, NOW)).id());

        fromTransaction(() -> {
            ModerationCase mediaCase = cases.findById(caseId).orElseThrow();
            mediaCase.moveToSpot(spot, NOW.plusSeconds(1));
            return cases.save(mediaCase);
        });

        assertThat(cases.findActiveByTarget(ModerationTargetType.MEDIA, media)).isEmpty();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot))
                .get()
                .satisfies(moved -> {
                    assertThat(moved.id()).isEqualTo(caseId);
                    assertThat(moved.reportCount()).isEqualTo(1);
                });
    }

    private static AiValidationCompletedEvent aiResult(UUID media, UUID spot, String status) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot, status, 80, 0, 80, 80,
                List.of(), NOW);
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }

    private <T> T fromTransaction(java.util.function.Supplier<T> work) {
        return new TransactionTemplate(transactionManager).execute(status -> work.get());
    }
}
