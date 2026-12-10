package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.SpotRuleSettings;
import com.parkio.parking.application.port.ParkingSessionRepository;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ParkingSpotStatusHistoryRepository;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.ParkingSpotStatusHistory;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import jakarta.persistence.EntityManager;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * The nearby search and its count list exactly the spots the domain calls visible (one negative
 * report keeps a spot listed, two hide it), and the queries behind the claim undo, the suspension
 * and the photo-usage answer read the real schema.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@Transactional
class CommunitySpotRulesPostgresIT {
    private static final double LAT = 41.0082;
    private static final double LNG = 28.9784;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_community_rules_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired ParkingSpotRepository spots;
    @Autowired ParkingSessionRepository sessions;
    @Autowired ParkingSpotStatusHistoryRepository history;
    @Autowired EntityManager entityManager;
    @Autowired JdbcClient jdbc;
    @Autowired ParkingSpotJpaRepository spotJpa;
    @Autowired JdbcTemplate jdbcTemplate;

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

    @BeforeEach
    void clean() {
        jdbc.sql("DELETE FROM parking_spots").update();
    }

    /** Both positions of the kill switch: one report listed (default) or hidden (the old visibility rule). */
    @ParameterizedTest(name = "single-report-hides={0}")
    @ValueSource(booleans = {false, true})
    void nearbySearchAndCountMatchTheDomainVisibilityRule(boolean singleReportHides) {
        ParkingSpotRepositoryAdapter search = new ParkingSpotRepositoryAdapter(spotJpa, jdbcTemplate,
                new SpotRuleSettings(singleReportHides, Duration.ofMinutes(5), true, true));
        Instant now = Instant.now();
        List<ParkingSpot> all = new ArrayList<>();
        double offset = 0;
        // Every confidence step a spot can reach, with zero to two FILLED reports, in each status.
        for (ParkingSpotStatus status : ParkingSpotStatus.values()) {
            for (double confidence : new double[] {1.0, 0.6, 0.2, 0.0}) {
                for (int filled = 0; filled <= 2; filled++) {
                    offset += 0.00001;
                    all.add(spots.save(spot(UUID.randomUUID(), status, confidence, filled,
                            LegalStatus.LEGAL, now.plus(10, ChronoUnit.MINUTES), now, LAT + offset)));
                }
            }
        }
        all.add(spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, 1.0, 0, LegalStatus.ILLEGAL_OR_RISKY,
                now.plus(10, ChronoUnit.MINUTES), now, LAT)));
        all.add(spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.SUSPICIOUS, 0.6, 0, LegalStatus.LEGAL,
                now.minus(1, ChronoUnit.MINUTES), now, LAT)));
        entityManager.flush();
        entityManager.clear();

        Instant check = Instant.now();
        List<UUID> expected = all.stream()
                .filter(s -> s.isVisibleForSearch(check, singleReportHides)).map(ParkingSpot::id).toList();
        List<UUID> found = search.findNearby(LAT, LNG, 5_000, 1_000).stream().map(ParkingSpot::id).toList();

        assertThat(found).containsExactlyInAnyOrderElementsOf(expected);
        assertThat(search.countNearbyVisible(LAT, LNG, 5_000)).isEqualTo(expected.size());
        List<ParkingSpot> listed = all.stream().filter(s -> expected.contains(s.id())).toList();
        if (singleReportHides) {
            // The old visibility rule: no SUSPICIOUS spot is listed.
            assertThat(listed).noneMatch(s -> s.status() == ParkingSpotStatus.SUSPICIOUS);
        } else {
            // One negative signal: listed SUSPICIOUS spots exist; two: none of them is listed.
            assertThat(listed)
                    .anyMatch(s -> s.status() == ParkingSpotStatus.SUSPICIOUS)
                    .noneMatch(s -> s.status() == ParkingSpotStatus.SUSPICIOUS && s.negativeReportCount() != 1);
        }
    }

    @Test
    void suspensionLocksOpenAndRecentlyTakenSpotsOfTheOwnerOnly() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        ParkingSpot active = spots.save(spot(owner, ParkingSpotStatus.ACTIVE, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now, LAT));
        ParkingSpot pending = spots.save(spot(owner, ParkingSpotStatus.PENDING_REVIEW, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now, LAT));
        ParkingSpot recentlyFilled = spots.save(spot(owner, ParkingSpotStatus.FILLED, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now, LAT));
        spots.save(spot(owner, ParkingSpotStatus.FILLED, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now.minus(1, ChronoUnit.HOURS), LAT));
        spots.save(spot(owner, ParkingSpotStatus.EXPIRED, 1.0, 0, LegalStatus.LEGAL,
                now.minus(1, ChronoUnit.MINUTES), now, LAT));
        spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now, LAT));
        entityManager.flush();

        assertThat(spots.lockOpenOrRecentlyFilledByOwner(owner, now.minus(5, ChronoUnit.MINUTES)))
                .extracting(ParkingSpot::id)
                .containsExactlyInAnyOrder(active.id(), pending.id(), recentlyFilled.id());
        assertThat(spots.lockById(active.id())).isPresent();
    }

    @Test
    void mediaUsageCountsEverySpotWhoseReviewDidNotFail() {
        Instant now = Instant.now();
        ParkingSpot expired = spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.EXPIRED, 1.0, 0, LegalStatus.LEGAL,
                now.minus(1, ChronoUnit.MINUTES), now, LAT));
        ParkingSpot failed = spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.REVIEW_FAILED, 1.0, 0,
                LegalStatus.LEGAL, now.plus(1, ChronoUnit.MINUTES), now, LAT));
        entityManager.flush();

        assertThat(spots.findMediaIdsInUse(List.of(expired.mediaId(), failed.mediaId(), UUID.randomUUID())))
                .containsExactly(expired.mediaId());
        assertThat(spots.findMediaIdsInUse(List.of())).isEmpty();
    }

    @Test
    void claimRecordsAndHistoryLookupsReadTheNewColumns() {
        Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        UUID user = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSession first = ParkingSession.startCommunityClaim(user, spotId, LAT, LNG,
                now.plus(5, ChronoUnit.MINUTES), now.minus(2, ChronoUnit.MINUTES));
        first.cancel(now.minus(1, ChronoUnit.MINUTES));
        first.markClaimUndone(now.minus(1, ChronoUnit.MINUTES));
        sessions.save(first);
        ParkingSession second = sessions.save(ParkingSession.startCommunityClaim(user, spotId, LAT, LNG, null, now));
        entityManager.flush();
        entityManager.clear();

        assertThat(sessions.findLatestCommunityClaim(spotId, user)).get().satisfies(found -> {
            assertThat(found.getId()).isEqualTo(second.getId());
            assertThat(found.getCommunitySpotId()).isEqualTo(spotId);
            assertThat(found.getClaimUndoUntil()).isNull();
        });
        assertThat(sessions.existsUndoneCommunityClaim(spotId, user)).isTrue();
        assertThat(sessions.existsUndoneCommunityClaim(spotId, UUID.randomUUID())).isFalse();

        ParkingSpot spot = spots.save(spot(UUID.randomUUID(), ParkingSpotStatus.FILLED, 1.0, 0, LegalStatus.LEGAL,
                now.plus(10, ChronoUnit.MINUTES), now, LAT));
        entityManager.flush();
        history.save(ParkingSpotStatusHistory.record(spot.id(), ParkingSpotStatus.ACTIVE, ParkingSpotStatus.FILLED,
                "CLAIMED", now.minus(1, ChronoUnit.SECONDS)));
        history.save(ParkingSpotStatusHistory.record(spot.id(), ParkingSpotStatus.FILLED, ParkingSpotStatus.FILLED,
                "OWNER_SUSPENDED", now));
        entityManager.flush();

        assertThat(history.findLatest(spot.id())).get()
                .extracting(ParkingSpotStatusHistory::reason).isEqualTo("OWNER_SUSPENDED");
        assertThat(history.existsBySpotIdAndReason(spot.id(), "CLAIMED")).isTrue();
        assertThat(history.existsBySpotIdAndReason(spot.id(), "MODERATOR_REJECTED_AFTER_END")).isFalse();
    }

    private static ParkingSpot spot(UUID owner, ParkingSpotStatus status, double confidence, int filled,
                                    LegalStatus legalStatus, Instant expiresAt, Instant updatedAt, double latitude) {
        Instant created = updatedAt.minus(1, ChronoUnit.MINUTES);
        return new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(), latitude, LNG, null, null, false,
                Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, legalStatus, Set.of(), status, confidence,
                0, filled, expiresAt, created, updatedAt, null,
                status.isPendingModeration() ? null : created, created.plus(Duration.ofHours(24)), 0, null, null,
                null);
    }
}
