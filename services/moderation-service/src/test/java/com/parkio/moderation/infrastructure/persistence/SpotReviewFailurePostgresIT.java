package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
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
 * #814 on the real schema (Flyway V17, Hibernate validate): a spot whose review ended in
 * parking-service keeps its first failure, and its case is stored as EXPIRED with the reason and
 * refuses a late decision.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotReviewFailurePostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-05T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_review_failure_it")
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
    private ModerationApplicationService service;

    @Autowired
    private ModerationCaseRepository cases;

    @Autowired
    private SpotReviewFailureRepository spotReviewFailures;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    void aSpotKeepsItsFirstReviewFailure() {
        UUID spot = UUID.randomUUID();

        inTransaction(() -> spotReviewFailures.record(spot, "STALE_BEFORE_PUBLICATION", NOW, NOW));
        inTransaction(() -> spotReviewFailures.record(spot, "MODERATION_RETRIES_EXHAUSTED", NOW, NOW));

        assertThat(spotReviewFailures.hasFailed(spot)).isTrue();
        assertThat(spotReviewFailures.hasFailed(UUID.randomUUID())).isFalse();
    }

    @Test
    void theCaseOfASpotWhoseReviewEndedIsStoredAsExpiredAndRefusesALateDecision() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "WARNING", 70, 55, 80, 70, List.of("FIRE_HYDRANT"), NOW));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        ParkingSpotReviewFailedEvent failure = new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot, media,
                "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW);

        service.handleParkingSpotReviewFailed(failure);
        service.handleParkingSpotReviewFailed(failure); // redelivery

        ModerationCase expired = cases.findById(caseId).orElseThrow();
        assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        assertThat(expired.resolutionAction()).isNull();
        assertThat(cases.findByStatus(ModerationStatus.EXPIRED)).extracting(ModerationCase::id).contains(caseId);
        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertThat(cases.findById(caseId).orElseThrow().status()).isEqualTo(ModerationStatus.EXPIRED);
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }
}
