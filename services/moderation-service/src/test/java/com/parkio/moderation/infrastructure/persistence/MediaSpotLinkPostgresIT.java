package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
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
 * #821 on the real schema (Flyway V16, Hibernate validate): a media object keeps its first spot
 * link, and a media case moved to its spot is stored under the spot.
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

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }

    private <T> T fromTransaction(java.util.function.Supplier<T> work) {
        return new TransactionTemplate(transactionManager).execute(status -> work.get());
    }
}
