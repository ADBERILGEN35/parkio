package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.SpotEndingRepository;
import com.parkio.moderation.application.port.SpotEndingRepository.SpotEnding;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * {@code spot_endings} on the real schema (Flyway V22, Hibernate validate): the first end of a spot
 * is kept, an undone claim removes only a recorded claim, and the lookup by spot ids returns only
 * the spots asked for.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotEndingPostgresIT {

    private static final Instant ENDED = Instant.parse("2026-12-10T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_spot_endings_it")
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
    private SpotEndingRepository endings;

    @Test
    void theFirstEndIsKeptAndOnlyTheSpotsAskedForAreReturned() {
        UUID expired = UUID.randomUUID();
        UUID filled = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        endings.record(expired, "OWNER_SUSPENDED", ENDED, ENDED);
        endings.record(expired, "CLAIMED", ENDED.plusSeconds(60), ENDED.plusSeconds(60));
        endings.record(filled, "FILLED", ENDED, ENDED);
        endings.record(other, "EXPIRED", ENDED, ENDED);

        Map<UUID, SpotEnding> found = endings.findBySpotIds(List.of(expired, filled, UUID.randomUUID()));

        assertThat(found).containsOnlyKeys(expired, filled);
        assertThat(found.get(expired).reason()).isEqualTo("OWNER_SUSPENDED");
        assertThat(found.get(expired).endedAt().truncatedTo(ChronoUnit.MILLIS)).isEqualTo(ENDED);
        assertThat(found.get(filled).reason()).isEqualTo("FILLED");
        assertThat(endings.findBySpotIds(List.of())).isEmpty();
    }

    @Test
    void anUndoneClaimRemovesOnlyARecordedClaim() {
        UUID claimed = UUID.randomUUID();
        UUID expired = UUID.randomUUID();
        endings.record(claimed, "CLAIMED", ENDED, ENDED);
        endings.record(expired, "EXPIRED", ENDED, ENDED);

        endings.forgetClaim(claimed);
        endings.forgetClaim(expired);

        assertThat(endings.findBySpotIds(List.of(claimed, expired))).containsOnlyKeys(expired);
        // A spot claimed again after the undo is recorded again.
        endings.record(claimed, "CLAIMED", ENDED.plusSeconds(120), ENDED.plusSeconds(120));
        assertThat(endings.findBySpotIds(List.of(claimed))).containsOnlyKeys(claimed);
    }
}
