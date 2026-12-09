package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gamification.application.event.UserErasureRequestedEvent;
import com.parkio.gamification.application.event.UserSuspensionChangedEvent;
import com.parkio.gamification.domain.UserLevelProgress;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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

/** The public ranking on PostgreSQL with the Flyway schema: tie order and suspended accounts. */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class LeaderboardPostgresIT {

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

    private static final Instant T0 = Instant.parse("2026-12-01T10:00:00Z");

    @Autowired private GamificationApplicationService service;
    @Autowired private LeaderboardEligibilityService eligibility;
    @Autowired private AccountErasureHandler erasure;
    @Autowired private JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM leaderboard_exclusions");
        jdbc.update("DELETE FROM user_level_progress");
    }

    @Test
    void equalTotalsAreRankedByWhoReachedThemFirstOnEveryRequest() {
        UUID leader = progress(50, T0.plusSeconds(500));
        UUID late = progress(5, T0.plusSeconds(300));
        UUID early = progress(5, T0.plusSeconds(100));
        UUID middle = progress(5, T0.plusSeconds(200));

        assertThat(ids(service.getLeaderboard(4))).containsExactly(leader, early, middle, late);
        assertThat(ids(service.getLeaderboard(2))).containsExactly(leader, early);
        assertThat(ids(service.getLeaderboard(3))).containsExactly(leader, early, middle);
    }

    @Test
    void suspendedAccountsLeaveTheRankingUntilRestored() {
        UUID first = progress(90, T0);
        UUID second = progress(40, T0);

        eligibility.handleUserSuspended(new UserSuspensionChangedEvent(UUID.randomUUID(), first, T0.plusSeconds(60)));
        assertThat(ids(service.getLeaderboard(10))).containsExactly(second);

        eligibility.handleUserRestored(new UserSuspensionChangedEvent(UUID.randomUUID(), first, T0.plusSeconds(120)));
        assertThat(ids(service.getLeaderboard(10))).containsExactly(first, second);
    }

    @Test
    void aLateOlderRestoreDoesNotUndoANewerSuspension() {
        UUID user = progress(90, T0);

        eligibility.handleUserSuspended(new UserSuspensionChangedEvent(UUID.randomUUID(), user, T0.plusSeconds(120)));
        eligibility.handleUserRestored(new UserSuspensionChangedEvent(UUID.randomUUID(), user, T0.plusSeconds(60)));

        assertThat(ids(service.getLeaderboard(10))).isEmpty();
    }

    @Test
    void erasureRemovesTheSuspensionRecord() {
        UUID user = progress(90, T0);
        eligibility.handleUserSuspended(new UserSuspensionChangedEvent(UUID.randomUUID(), user, T0));

        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, T0));

        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM leaderboard_exclusions WHERE user_id = ?", Long.class, user)).isZero();
    }

    private UUID progress(long points, Instant updatedAt) {
        UUID user = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO user_level_progress (user_id, total_points, current_level, version, created_at, updated_at)
                VALUES (?, ?, 1, 0, ?, ?)""", user, points, Timestamp.from(T0), Timestamp.from(updatedAt));
        return user;
    }

    private static List<UUID> ids(List<UserLevelProgress> rows) {
        return rows.stream().map(UserLevelProgress::userId).toList();
    }
}
