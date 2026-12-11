package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.doThrow;

import com.parkio.parking.application.port.ParkingSpotStatusHistoryRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** A spot that fails inside a legacy policy reset batch rolls back alone; the rest of the batch is kept. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class LegacyPolicyResetPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_legacy_reset_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired LegacyPolicyResetApplicationService reset;
    @Autowired JdbcTemplate jdbc;
    @MockitoSpyBean ParkingSpotStatusHistoryRepository history;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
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
    }

    @Test
    void aSpotThatFailsRollsBackAloneAndTheOthersAreReset() {
        UUID failing = insertActiveSpot(Instant.parse("2026-07-01T10:00:00Z"));
        UUID other = insertActiveSpot(Instant.parse("2026-07-01T11:00:00Z"));
        doThrow(new IllegalStateException("history store refused the row"))
                .when(history).save(argThat(row -> row != null && failing.equals(row.spotId())));

        var report = reset.execute(LegacyPolicyResetApplicationService.DEFAULT_TARGET_POLICY, 10);

        assertThat(report.failedCount()).isEqualTo(1);
        assertThat(report.updatedCount()).isEqualTo(1);
        assertThat(status(failing)).isEqualTo("ACTIVE");
        assertThat(status(other)).isEqualTo("REJECTED");
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM parking_spot_status_history WHERE spot_id=? AND reason='LEGACY_POLICY_RESET'",
                Long.class, other)).isEqualTo(1L);
    }

    private String status(UUID spotId) {
        return jdbc.queryForObject("SELECT status FROM parking_spots WHERE id=?", String.class, spotId);
    }

    private UUID insertActiveSpot(Instant createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, expires_at,
                    created_at, updated_at, activated_at, moderation_deadline_at)
                VALUES (?, ?, ?, 38.42, 27.14, ST_SetSRID(ST_MakePoint(27.14, 38.42), 4326)::geography,
                    'SEDAN', 'STREET_PARKING', 'LEGAL', 'ACTIVE', now() + interval '1 hour', ?, ?, ?, ?)
                """, id, UUID.randomUUID(), UUID.randomUUID(),
                Timestamp.from(createdAt), Timestamp.from(createdAt), Timestamp.from(createdAt),
                Timestamp.from(createdAt.plusSeconds(1800)));
        return id;
    }
}
