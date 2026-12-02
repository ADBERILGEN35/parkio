package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.result.SmartReturnCheckCandidate;
import com.parkio.user.domain.SmartReturnTodayStatus;
import com.parkio.user.domain.UserPreference;
import com.parkio.user.infrastructure.persistence.jpa.UserPreferenceJpaRepository;
import java.sql.ResultSet;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.jpa.repository.Query;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #717: the due-return-check claim never takes a plan of a local day (Europe/Istanbul, UTC+3) before the
 * one {@code now} is in. #787: a check's completion applies only to its own claim. Real PostgreSQL and the
 * real native query, with explicit instants and a fixed service clock, so nothing depends on the wall clock.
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

    /** 18:16 on 3 December in Istanbul: the service's clock, for an edit made while a check runs (#787). */
    private static final Instant WHILE_THE_CHECK_RUNS = Instant.parse("2026-12-03T15:16:00Z");

    @TestBean
    Clock clock;

    static Clock clock() {
        return Clock.fixed(WHILE_THE_CHECK_RUNS, ZoneOffset.UTC);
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
        List<SmartReturnCheckCandidate> due =
                users.claimDueSmartReturnChecks(Instant.parse("2026-11-29T20:59:59Z"), 10);
        assertThat(due).extracting(SmartReturnCheckCandidate::userId)
                .containsExactly(eveningPlan, justAfterMidnightPlan);
        users.completeSmartReturnCheck(justAfterMidnightPlan, due.get(1).claimedAt(), false,
                Instant.parse("2026-11-29T21:00:30Z"));

        // 00:20 on the 30th: the evening plan's claim has expired, but its day is over, so it is not
        // claimed again; 00:30 is due.
        assertThat(users.claimDueSmartReturnChecks(Instant.parse("2026-11-29T21:20:00Z"), 10))
                .extracting(SmartReturnCheckCandidate::userId)
                .containsExactly(afterMidnightPlan);
    }

    @Test
    void readsTheCheckIndexFromTheStartOfTheDay() throws Exception {
        // A plan whose day ended without a completed check (a scheduler outage) stays in the partial
        // index for good. The claim runs every minute, so it must range-scan past such plans.
        plan(4, Instant.parse("2026-11-20T15:30:00Z"), LocalDate.of(2026, 11, 20));
        plan(5, Instant.parse("2026-11-30T15:30:00Z"), LocalDate.of(2026, 11, 30));
        // 18:20 on the 30th; the day began at 2026-11-29T21:00:00Z.
        String claim = claimSql(Instant.parse("2026-11-30T15:20:00Z"), LocalDate.of(2026, 11, 30),
                Instant.parse("2026-11-29T21:00:00Z"));

        // With sequential scans off, the plan shows how the claim reads the index.
        String queryPlan = jdbc.execute((ConnectionCallback<String>) connection -> {
            try (Statement statement = connection.createStatement()) {
                statement.execute("SET enable_seqscan = off");
                try (ResultSet rows = statement.executeQuery("EXPLAIN (FORMAT JSON) " + claim)) {
                    rows.next();
                    return rows.getString(1);
                } finally {
                    statement.execute("RESET enable_seqscan");
                }
            }
        });

        // Without the bound, the Index Cond is only "today_expected_return_at IS NOT NULL": the whole index.
        assertThat(queryPlan)
                .contains("\"Index Name\": \"idx_user_preferences_smart_return_check_due\"")
                .containsPattern("\"Index Cond\": \"[^\"]*today_expected_return_at >= '");
    }

    @Test
    void aCheckStillRunningWhenThePlanIsEditedDoesNotCompleteTheEditedPlan() {
        // Back at 18:30 on 3 December, with a 15-minute lead. Each claim's instant has nanoseconds, as the
        // scheduler's clock gives them; PostgreSQL keeps microseconds.
        UUID user = plan(6, Instant.parse("2026-12-03T15:30:00Z"), LocalDate.of(2026, 12, 3));
        List<SmartReturnCheckCandidate> due =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-03T15:15:00.123456789Z"), 10);
        assertThat(due).extracting(SmartReturnCheckCandidate::userId).containsExactly(user);

        // 18:16: the user moves the return to 19:30 while the check runs. Then the check completes.
        Instant movedTo = Instant.parse("2026-12-03T16:30:00Z");
        users.updateSmartReturnTime(user, new SmartReturnReturnTimeCommand(movedTo));
        users.completeSmartReturnCheck(user, due.get(0).claimedAt(), true, Instant.parse("2026-12-03T15:16:30Z"));

        // The check was for the plan before the edit: the edited plan is neither completed nor notified.
        UserPreference edited = users.getMySmartReturn(user);
        assertThat(edited.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(edited.todayExpectedReturnAt()).isEqualTo(movedTo);
        assertThat(edited.todayReturnCheckCompletedAt()).isNull();
        assertThat(edited.todayNotificationSentAt()).isNull();

        // 19:15: the edited plan's own check is claimed, and its completion applies.
        List<SmartReturnCheckCandidate> dueAgain =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-03T16:15:00.987654789Z"), 10);
        assertThat(dueAgain).singleElement().satisfies(check -> {
            assertThat(check.userId()).isEqualTo(user);
            assertThat(check.expectedReturnAt()).isEqualTo(movedTo);
            assertThat(check.claimRetried()).isFalse();
        });
        // 789 nanoseconds would round up, so this tells truncation from rounding. The claim is handed out
        // truncated to the microsecond, and the completion below matches the stored claim only if that was
        // truncated too.
        assertThat(dueAgain.get(0).claimedAt()).isEqualTo(Instant.parse("2026-12-03T16:15:00.987654Z"));
        users.completeSmartReturnCheck(user, dueAgain.get(0).claimedAt(), false, Instant.parse("2026-12-03T16:15:30Z"));
        UserPreference completed = users.getMySmartReturn(user);
        assertThat(completed.todayReturnCheckCompletedAt()).isEqualTo(Instant.parse("2026-12-03T16:15:30Z"));
        assertThat(completed.todayNotificationSentAt()).isNull();
    }

    /** The repository's claim query, with its parameters bound as literals. */
    private static String claimSql(Instant now, LocalDate today, Instant dayStart) throws NoSuchMethodException {
        String sql = UserPreferenceJpaRepository.class
                .getMethod("claimDueSmartReturnChecks", Instant.class, LocalDate.class, Instant.class, int.class)
                .getAnnotation(Query.class)
                .value();
        return sql.replace(":now", "TIMESTAMPTZ '" + now + "'")
                .replace(":today", "DATE '" + today + "'")
                .replace(":dayStart", "TIMESTAMPTZ '" + dayStart + "'")
                .replace(":limit", "10");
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
