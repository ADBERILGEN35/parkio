package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.result.SmartReturnPromptCandidate;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #732: notification-service claims morning prompts batch after batch until a batch comes back short.
 * That relies on this claim: each call marks the users it returns for the day, so the calls of one day
 * return disjoint batches until no one is left, a retried call returns no one again, and the next day
 * starts over. #757: a user who already answered for the prompt day is not handed out at all. Real
 * PostgreSQL and the real native query; the service's clock is a test clock (Istanbul is UTC+3).
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class SmartReturnDuePromptsPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        r.add("spring.datasource.username", POSTGRES::getUsername);
        r.add("spring.datasource.password", POSTGRES::getPassword);
        r.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        r.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        r.add("spring.flyway.enabled", () -> "true");
    }

    private static final LocalDate DAY = LocalDate.of(2026, 12, 1);

    /** The clock the service answers with; each test sets it. */
    private static final MovableClock CLOCK = new MovableClock(Instant.parse("2026-12-01T04:30:00Z"));

    @TestBean
    Clock clock;

    static Clock clock() {
        return CLOCK;
    }

    @Autowired
    UserApplicationService users;

    @Autowired
    JdbcTemplate jdbc;

    @BeforeEach
    void noUsersYet() {
        jdbc.execute("TRUNCATE user_profiles CASCADE");
    }

    @Test
    void claimsDisjointBatchesUntilNoOneIsLeftThenStartsOverTheNextDay() {
        Set<UUID> eligible = new HashSet<>();
        for (int n = 1; n <= 5; n++) {
            eligible.add(user(n, true, true));
        }
        user(6, false, true); // notifications off
        user(7, true, false); // no saved home

        List<List<UUID>> batches = new ArrayList<>();
        for (int call = 0; call < 4; call++) {
            batches.add(claim(DAY, 2));
        }

        assertThat(batches).extracting(List::size).containsExactly(2, 2, 1, 0);
        List<UUID> claimed = batches.stream().flatMap(List::stream).toList();
        assertThat(claimed).doesNotHaveDuplicates();
        assertThat(new HashSet<>(claimed)).isEqualTo(eligible);
        assertThat(claim(DAY, 10)).as("a retried claim on the same day").isEmpty();
        assertThat(claim(DAY.plusDays(1), 10)).containsExactlyInAnyOrderElementsOf(eligible);
    }

    @Test
    void skipsUsersWhoAlreadyAnsweredForThePromptDay() {
        // 30 November, 10:00 in Istanbul: an answer for that day, not for the prompt day.
        CLOCK.set(Instant.parse("2026-11-30T07:00:00Z"));
        UUID answeredTheDayBefore = user(5, true, true);
        users.markSmartReturnLeftByCar(answeredTheDayBefore,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-30T15:30:00Z")));

        // 1 December, 07:30 in Istanbul, before the first morning run: three users answer in the app.
        CLOCK.set(Instant.parse("2026-12-01T04:30:00Z"));
        UUID leftByCar = user(1, true, true);
        UUID notByCar = user(2, true, true);
        UUID cancelled = user(3, true, true);
        UUID unanswered = user(4, true, true);
        users.markSmartReturnLeftByCar(leftByCar,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T15:30:00Z")));
        users.markSmartReturnNotByCar(notByCar);
        users.markSmartReturnLeftByCar(cancelled,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T15:30:00Z")));
        users.cancelSmartReturnToday(cancelled);

        // The morning runs from 08:00: one push for each user without an answer for the day, and a
        // retried run pushes no one again.
        CLOCK.set(Instant.parse("2026-12-01T05:00:00Z"));
        assertThat(claim(DAY, 10)).containsExactlyInAnyOrder(unanswered, answeredTheDayBefore);
        assertThat(claim(DAY, 10)).as("a retried claim on the same day").isEmpty();
    }

    private List<UUID> claim(LocalDate day, int limit) {
        return users.claimDueSmartReturnPrompts(day, limit).stream().map(SmartReturnPromptCandidate::userId).toList();
    }

    private UUID user(int n, boolean notificationsEnabled, boolean savedHome) {
        UUID authUserId = UUID.fromString("00000000-0000-4000-8000-0000000732a" + n);
        UUID profileId = UUID.fromString("00000000-0000-4000-8000-0000000732b" + n);
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')",
                profileId, authUserId, "User " + n);
        jdbc.update("""
                INSERT INTO user_preferences (
                    id, user_profile_id, notifications_enabled, smart_return_enabled, home_latitude, home_longitude)
                VALUES (?, ?, ?, true, ?, ?)
                """,
                UUID.fromString("00000000-0000-4000-8000-0000000732c" + n), profileId, notificationsEnabled,
                savedHome ? 38.4237 : null, savedHome ? 27.1428 : null);
        return authUserId;
    }

    /** A clock that stays where the test puts it. */
    private static final class MovableClock extends Clock {
        private volatile Instant now;

        private MovableClock(Instant now) {
            this.now = now;
        }

        void set(Instant instant) {
            now = instant;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return Clock.fixed(now, zone);
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
