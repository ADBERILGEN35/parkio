package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.notification.application.event.PointsDeductedEvent;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * C16 (review of #987) on PostgreSQL, through the real mapping and V22: the owner's points taken back before the undo
 * of the claim are held, the undo's notice names them, and every fact held about the undo goes; the claimer's points
 * taken back are told to nobody.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class HeldDecisionFactPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private NotificationApplicationService service;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void pointsTakenBackBeforeTheUndoJoinTheOwnersNoticeAndNothingStaysHeld() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ParkingSpotClaimUndoneEvent undone = new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, claimer,
                Instant.now().minusSeconds(120), Instant.now());

        service.handlePointsDeducted(refund(claimer, 5, undone.eventId()));
        service.handlePointsDeducted(refund(owner, 10, undone.eventId()));
        assertThat(heldFor(undone.eventId())).containsExactlyInAnyOrder(owner, claimer);
        assertThat(noticesOf(owner)).isEmpty();

        service.handleParkingSpotClaimUndone(undone);

        assertThat(noticesOf(owner)).singleElement().satisfies(metadata -> assertThat(metadata)
                .contains("\"messageKey\":\"spotClaimUndone\"", "\"points\":\"10\"", "\"parkingSpotId\":\"" + spot));
        assertThat(noticesOf(claimer)).isEmpty();
        assertThat(heldFor(undone.eventId())).isEmpty();
    }

    private static PointsDeductedEvent refund(UUID user, long points, UUID undo) {
        return new PointsDeductedEvent(UUID.randomUUID(), user, points, "PARKING_CLAIMED", 100, undo, Instant.now(),
                true);
    }

    private List<UUID> heldFor(UUID decision) {
        return jdbc.queryForList("SELECT user_id FROM held_decision_facts WHERE decision_id = ?", UUID.class, decision);
    }

    private List<String> noticesOf(UUID user) {
        return jdbc.queryForList("SELECT metadata FROM notifications WHERE user_id = ?", String.class, user);
    }
}
