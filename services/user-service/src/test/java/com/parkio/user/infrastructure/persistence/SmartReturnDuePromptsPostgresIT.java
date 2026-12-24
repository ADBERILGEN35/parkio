package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.result.SmartReturnCheckCandidate;
import com.parkio.user.application.result.SmartReturnPromptCandidate;
import com.parkio.user.domain.SmartReturnTodayStatus;
import com.parkio.user.domain.UserPreference;
import com.parkio.user.presentation.InternalUserController;
import java.sql.Timestamp;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #732: notification-service claims morning prompts batch after batch until a batch comes back short.
 * That relies on this claim: each call marks the users it returns for the day, so the calls of one day
 * return disjoint batches until no one is left, a retried call returns no one again, and the next day
 * starts over. #757: a user who already answered for the prompt day is not handed out at all. #787: a
 * return check's completion does not end a plan moved while the check ran. Real PostgreSQL and the real
 * native query; the service's clock is a test clock (Istanbul is UTC+3).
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

    /**
     * DB-14: within a run notification-service names the last user of the batch before. The next batch goes on behind
     * that user and does not pass over everyone claimed already. Whoever became due in front of them meanwhile is
     * reached by the next run, which begins without a name.
     */
    @Test
    void aClaimGoesOnBehindTheUserItNames() throws Exception {
        List<UUID> inOrder = new ArrayList<>();
        for (int n = 1; n <= 5; n++) {
            inOrder.add(user(n, true, true));
        }

        List<UUID> first = claimOverHttp(2, null);
        assertThat(first).isEqualTo(inOrder.subList(0, 2));
        dueAgain(inOrder.get(0));

        assertThat(claimOverHttp(2, first.get(1))).isEqualTo(inOrder.subList(2, 4));
        assertThat(claimOverHttp(2, null)).containsExactly(inOrder.get(0), inOrder.get(4));
    }

    /** The named user can be gone by the next claim, with a deleted account: the claim then begins at the front. */
    @Test
    void aClaimBehindAnUnknownUserBeginsAtTheFront() throws Exception {
        UUID due = user(1, true, true);

        assertThat(claimOverHttp(2, UUID.fromString("00000000-0000-4000-8000-0000000732ff"))).containsExactly(due);
    }

    private List<UUID> claimOverHttp(int limit, UUID after) throws Exception {
        MockHttpServletRequestBuilder request = post("/internal/users/smart-return/due-prompts")
                .param("promptDate", DAY.toString())
                .param("limit", String.valueOf(limit));
        if (after != null) {
            request.param("after", after.toString());
        }
        String body = MockMvcBuilders.standaloneSetup(new InternalUserController(users, true)).build()
                .perform(request)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JsonPath.<List<String>>read(body, "$[*].userId").stream().map(UUID::fromString).toList();
    }

    private void dueAgain(UUID authUserId) {
        assertThat(jdbc.update("""
                UPDATE user_preferences SET last_smart_return_prompt_date = NULL
                WHERE user_profile_id = (SELECT id FROM user_profiles WHERE auth_user_id = ?)""", authUserId))
                .isEqualTo(1);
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

    @Test
    void anOvernightPlanAnswersItsOwnDayAndItsReturnDayOpensOnceTheCheckCompletes() {
        // 1 December, 07:30 in Istanbul, before the first morning run.
        CLOCK.set(Instant.parse("2026-12-01T04:30:00Z"));
        UUID backAfterMidnight = user(1, true, true);
        UUID backNextEvening = user(2, true, true);
        UUID backInTwoDays = user(3, true, true);
        UUID unanswered = user(4, true, true);
        // Returns at 00:30 on the 2nd, 18:00 on the 2nd and 18:00 on the 3rd.
        users.markSmartReturnLeftByCar(backAfterMidnight,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T21:30:00Z")));
        users.markSmartReturnLeftByCar(backNextEvening,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-02T15:00:00Z")));
        users.markSmartReturnLeftByCar(backInTwoDays,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-03T15:00:00Z")));

        // The day they left: each answered it, whatever the return time.
        CLOCK.set(Instant.parse("2026-12-01T05:00:00Z"));
        assertThat(claim(DAY, 10)).containsExactly(unanswered);

        // 00:15 on the 2nd: the return check of the plan back at 00:30 runs and completes.
        List<SmartReturnCheckCandidate> due =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-01T21:15:00Z"), 10);
        assertThat(due).extracting(SmartReturnCheckCandidate::userId).containsExactly(backAfterMidnight);
        users.completeSmartReturnCheck(backAfterMidnight, due.get(0).claimedAt(), false,
                Instant.parse("2026-12-01T21:16:00Z"));

        // 08:00 on the 2nd: that trip is over, so its return day is open. The other plans are still
        // active, so their users are not asked, in the push or in the apps.
        CLOCK.set(Instant.parse("2026-12-02T05:00:00Z"));
        assertThat(claim(DAY.plusDays(1), 10)).containsExactlyInAnyOrder(backAfterMidnight, unanswered);
        assertThat(users.getMySmartReturn(backAfterMidnight).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(users.getMySmartReturn(backNextEvening).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(users.getMySmartReturn(backInTwoDays).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
    }

    @Test
    void movingAnOvernightPlansReturnTimeStillOpensItsReturnDay() {
        // Given at 22:00 on the 1st for 01:30 on the 2nd.
        CLOCK.set(Instant.parse("2026-12-01T19:00:00Z"));
        UUID moved = user(1, true, true);
        users.markSmartReturnLeftByCar(moved, new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T22:30:00Z")));

        // At 00:40 on the 2nd, moved to 02:30. Its check runs at 02:15 and completes.
        CLOCK.set(Instant.parse("2026-12-01T21:40:00Z"));
        users.updateSmartReturnTime(moved, new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T23:30:00Z")));
        List<SmartReturnCheckCandidate> due =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-01T23:15:00Z"), 10);
        assertThat(due).extracting(SmartReturnCheckCandidate::userId).containsExactly(moved);
        users.completeSmartReturnCheck(moved, due.get(0).claimedAt(), false, Instant.parse("2026-12-01T23:16:00Z"));

        // 08:00 on the 2nd: the edit was not a new answer, so the return day is open.
        CLOCK.set(Instant.parse("2026-12-02T05:00:00Z"));
        assertThat(claim(DAY.plusDays(1), 10)).containsExactly(moved);
        assertThat(users.getMySmartReturn(moved).smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
    }

    @Test
    void anEditWhileTheCheckRunsKeepsTheReturnDayAnsweredUntilTheMovedPlansOwnCheckCompletes() {
        // Given at 22:00 on the 1st for 09:00 on the 2nd.
        CLOCK.set(Instant.parse("2026-12-01T19:00:00Z"));
        UUID moved = user(1, true, true);
        users.markSmartReturnLeftByCar(moved, new SmartReturnReturnTimeCommand(Instant.parse("2026-12-02T06:00:00Z")));

        // Its check is claimed at 08:45 on the 2nd. At 08:46, while the check runs, the return moves to 10:00.
        // Then the check completes, after finding spots.
        List<SmartReturnCheckCandidate> due =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-02T05:45:00Z"), 10);
        assertThat(due).extracting(SmartReturnCheckCandidate::userId).containsExactly(moved);
        CLOCK.set(Instant.parse("2026-12-02T05:46:00Z"));
        users.updateSmartReturnTime(moved, new SmartReturnReturnTimeCommand(Instant.parse("2026-12-02T07:00:00Z")));
        users.completeSmartReturnCheck(moved, due.get(0).claimedAt(), true, Instant.parse("2026-12-02T05:46:30Z"));

        // 08:50: the moved plan is still on its way back, so the user is not asked, and the old check's
        // notification is not recorded against it.
        CLOCK.set(Instant.parse("2026-12-02T05:50:00Z"));
        assertThat(claim(DAY.plusDays(1), 10)).isEmpty();
        UserPreference stillOnItsWay = users.getMySmartReturn(moved);
        assertThat(stillOnItsWay.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(stillOnItsWay.todayNotificationSentAt()).isNull();

        // 09:45: the moved plan's own check is claimed and completes. Then the 2nd opens.
        List<SmartReturnCheckCandidate> dueAgain =
                users.claimDueSmartReturnChecks(Instant.parse("2026-12-02T06:45:00Z"), 10);
        assertThat(dueAgain).extracting(SmartReturnCheckCandidate::userId).containsExactly(moved);
        users.completeSmartReturnCheck(moved, dueAgain.get(0).claimedAt(), false,
                Instant.parse("2026-12-02T06:45:30Z"));
        CLOCK.set(Instant.parse("2026-12-02T06:50:00Z"));
        assertThat(claim(DAY.plusDays(1), 10)).containsExactly(moved);
        assertThat(users.getMySmartReturn(moved).smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
    }

    @Test
    void aSuspendedUserGetsNeitherTheMorningPromptNorAReturnCheck() {
        CLOCK.set(Instant.parse("2026-12-01T04:30:00Z"));
        UUID active = user(1, true, true);
        UUID suspended = user(2, true, true);
        users.markSmartReturnLeftByCar(active,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T15:30:00Z")));
        users.markSmartReturnLeftByCar(suspended,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-12-01T15:30:00Z")));
        UUID suspendedNotAnswered = user(3, true, true);
        UUID activeNotAnswered = user(4, true, true);
        jdbc.update("UPDATE user_profiles SET status = 'SUSPENDED' WHERE auth_user_id IN (?, ?)",
                suspended, suspendedNotAnswered);

        CLOCK.set(Instant.parse("2026-12-01T05:00:00Z"));
        assertThat(claim(DAY, 10)).containsExactly(activeNotAnswered);
        assertThat(users.claimDueSmartReturnChecks(Instant.parse("2026-12-01T15:20:00Z"), 10))
                .extracting(SmartReturnCheckCandidate::userId)
                .containsExactly(active);
    }

    @Test
    void rowsSavedWithoutAnAnswerDayCountForTheDayTheyAreDatedBy() {
        // As saved before V24, or by an older instance: no smart_return_answered_date.
        UUID notByCar = user(1, true, true);
        UUID overnight = user(2, true, true);
        answeredWithoutItsDay(notByCar, "NOT_BY_CAR", null, DAY);
        answeredWithoutItsDay(overnight, "LEFT_BY_CAR", Instant.parse("2026-12-01T21:30:00Z"), DAY.plusDays(1));

        // "Not by car" counts for its day; the plan back after midnight is on its way back.
        assertThat(claim(DAY, 10)).isEmpty();
        assertThat(claim(DAY.plusDays(1), 10)).containsExactly(notByCar);
    }

    private void answeredWithoutItsDay(UUID authUserId, String status, Instant expectedReturnAt, LocalDate day) {
        int updated = jdbc.update("""
                UPDATE user_preferences
                   SET smart_return_today_status = ?, today_expected_return_at = ?, smart_return_today_date = ?,
                       smart_return_answered_date = NULL
                 WHERE user_profile_id = (SELECT id FROM user_profiles WHERE auth_user_id = ?)
                """, status, expectedReturnAt == null ? null : Timestamp.from(expectedReturnAt), day, authUserId);
        assertThat(updated).isEqualTo(1);
    }

    private List<UUID> claim(LocalDate day, int limit) {
        return users.claimDueSmartReturnPrompts(day, null, limit).stream()
                .map(SmartReturnPromptCandidate::userId)
                .toList();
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
