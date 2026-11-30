package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.result.SmartReturnCheckCandidate;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #717: the due-return-check claim never takes a plan of a local day (Europe/Istanbul, UTC+3) before the
 * one {@code now} is in. Real PostgreSQL and the real native query, with explicit instants either side of
 * local midnight, so nothing depends on the wall clock.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class SmartReturnDueChecksPostgresIT {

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

    @Autowired
    UserApplicationService users;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void neverClaimsAPlanOfAnEarlierLocalDay() {
        // Returns at 23:50 on the 29th, 00:10 on the 30th and 00:30 on the 30th; all with a 15-minute lead.
        UUID eveningPlan = plan(1, Instant.parse("2026-11-29T20:50:00Z"), LocalDate.of(2026, 11, 29));
        UUID justAfterMidnightPlan = plan(3, Instant.parse("2026-11-29T21:10:00Z"), LocalDate.of(2026, 11, 30));
        UUID afterMidnightPlan = plan(2, Instant.parse("2026-11-29T21:30:00Z"), LocalDate.of(2026, 11, 30));

        // 23:59:59 on the 29th: the evening plan is due, and so is 00:10, 15 minutes before its return.
        assertThat(users.claimDueSmartReturnChecks(Instant.parse("2026-11-29T20:59:59Z"), 10))
                .extracting(SmartReturnCheckCandidate::userId)
                .containsExactly(eveningPlan, justAfterMidnightPlan);
        users.completeSmartReturnCheck(justAfterMidnightPlan, false, Instant.parse("2026-11-29T21:00:30Z"));

        // 00:20 on the 30th: the evening plan's claim has expired, but its day is over, so it is not
        // claimed again; 00:30 is due.
        assertThat(users.claimDueSmartReturnChecks(Instant.parse("2026-11-29T21:20:00Z"), 10))
                .extracting(SmartReturnCheckCandidate::userId)
                .containsExactly(afterMidnightPlan);
    }

    private UUID plan(int n, Instant expectedReturnAt, LocalDate todayDate) {
        UUID authUserId = UUID.fromString("00000000-0000-4000-8000-0000000017a" + n);
        UUID profileId = UUID.fromString("00000000-0000-4000-8000-0000000017b" + n);
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')",
                profileId, authUserId, "User " + n);
        jdbc.update("""
                INSERT INTO user_preferences (
                    id, user_profile_id, notifications_enabled, smart_return_enabled, home_latitude, home_longitude,
                    reminder_lead_minutes, smart_return_today_status, today_expected_return_at, smart_return_today_date)
                VALUES (?, ?, true, true, 38.4237, 27.1428, 15, 'LEFT_BY_CAR', ?, ?)
                """,
                UUID.fromString("00000000-0000-4000-8000-0000000017c" + n), profileId,
                Timestamp.from(expectedReturnAt), todayDate);
        return authUserId;
    }
}
