package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.parkio.notification.application.NotificationApplicationService;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

class SmartReturnSchedulerTest {

    private static final Instant NOW = Instant.parse("2026-06-06T12:00:00Z");
    /** The instant user-service stored for a candidate's claim. The scheduler only hands it back (#787). */
    private static final Instant CLAIMED_AT = Instant.parse("2026-06-06T11:59:59.123456Z");
    private static final String CAPPED = "parkio.smart_return.morning_prompt_runs_capped_total";
    private static final String LAST_RUNS_STOPPED_EARLY = "parkio.smart_return.morning_prompt_last_runs_stopped_early_total";
    private static final String RUNS_FAILED = "parkio.smart_return.morning_prompt_runs_failed_total";
    private static final Duration BUDGET = Duration.ofSeconds(60);
    private static final String CRON = "0 */5 8-10 * * *";
    private static final Duration MAX_LATE = Duration.ofMinutes(60);
    private static final String TOO_LATE = "parkio.smart_return.return_checks_too_late_total";

    private SmartReturnUserClient users;
    private SmartReturnParkingClient parking;
    private NotificationApplicationService notifications;
    private SmartReturnScheduler scheduler;

    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();

    @AfterEach
    void detachLog() {
        ((Logger) LoggerFactory.getLogger(SmartReturnScheduler.class)).detachAppender(logged);
    }

    @BeforeEach
    void setUp() {
        logged.start();
        ((Logger) LoggerFactory.getLogger(SmartReturnScheduler.class)).addAppender(logged);
        users = mock(SmartReturnUserClient.class);
        parking = mock(SmartReturnParkingClient.class);
        notifications = mock(NotificationApplicationService.class);
        scheduler = new SmartReturnScheduler(users, parking, notifications,
                Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(),
                true, true, "UTC", 100, 10, BUDGET, CRON, MAX_LATE);
    }

    @Test
    void morningPromptClaimsAndCreatesPromptOnce() {
        UUID user = UUID.randomUUID();
        when(users.claimDuePrompts(LocalDate.of(2026, 6, 6), null, 100))
                .thenReturn(List.of(new SmartReturnUserClient.PromptCandidate(user)));

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.promptedUsers()).isEqualTo(1);
        assertThat(summary.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnPrompt(user);
    }

    @Test
    void morningPromptWithNoClaimedCandidatesSendsNothing() {
        when(users.claimDuePrompts(LocalDate.of(2026, 6, 6), null, 100)).thenReturn(List.of());

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isZero();
        assertThat(summary.notificationsCreated()).isZero();
        assertThat(summary.failures()).isZero();
        verify(notifications, never()).createSmartReturnPrompt(any());
    }

    /**
     * #732: one run claims batch after batch until one comes back short, so the 250 eligible users all get
     * the prompt with the default batch of 100, not the first 100 only.
     */
    @Test
    void morningPromptReachesEveryEligibleUserBeyondOneBatch() {
        List<UUID> eligible = eligibleUsers(250);

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.eligibleUsers()).isEqualTo(250);
        assertThat(summary.notificationsCreated()).isEqualTo(250);
        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        verify(users, times(3)).claimDuePrompts(any(LocalDate.class), any(), anyInt());
    }

    /** #732: user-service marks each claimed user for the day, so a repeated or retried run prompts no one twice. */
    @Test
    void aRepeatedOrRetriedRunPromptsNoUserTwiceOnTheSameDay() {
        List<UUID> eligible = eligibleUsers(5);
        SmartReturnScheduler smallBatches = scheduler(NOW, 2);

        smallBatches.sendMorningPrompts();
        smallBatches.sendMorningPrompts();
        smallBatches.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        scheduler(NOW.plusSeconds(86_400), 2).sendMorningPrompts();
        for (UUID user : eligible) {
            verify(notifications, times(2)).createSmartReturnPrompt(user);
        }
    }

    /**
     * #732: the claimed users are marked for the day, so a prompt that fails must not drop the rest of
     * its batch. The run then claims no more, and the next one goes on.
     */
    @Test
    void aFailedPromptDoesNotDropTheRestOfItsClaimedBatch() {
        List<UUID> eligible = eligibleUsers(5);
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(0));
        SmartReturnScheduler smallBatches = scheduler(NOW, 2);

        SmartReturnSchedulerTickSummary first = smallBatches.sendMorningPrompts();

        assertThat(first.failures()).isEqualTo(1);
        assertThat(first.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnPrompt(eligible.get(1));
        verify(notifications, never()).createSmartReturnPrompt(eligible.get(2));

        smallBatches.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    /** #732: a run stops at its batch bound, counts it, and the next run goes on with the rest. */
    @Test
    void aRunStopsAtItsBatchBoundAndTheNextRunContinues() {
        List<UUID> eligible = eligibleUsers(5);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler bounded = scheduler(NOW, 2, 2, registry);

        SmartReturnSchedulerTickSummary first = bounded.sendMorningPrompts();

        assertThat(first.notificationsCreated()).isEqualTo(4);
        assertThat(registry.counter(CAPPED, "reason", "batches").count()).isEqualTo(1.0);
        verify(notifications, never()).createSmartReturnPrompt(eligible.get(4));

        SmartReturnSchedulerTickSummary second = bounded.sendMorningPrompts();

        assertThat(second.notificationsCreated()).isEqualTo(1);
        assertThat(registry.counter(CAPPED, "reason", "batches").count()).isEqualTo(1.0);
        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    /**
     * #732 review: a run stops claiming once it has used its time budget (60 s by default), so a slow
     * user-service, where each prompt's locale lookup waits out its timeout, cannot hold the scheduler
     * thread for all its batches. The next run goes on with the rest.
     */
    @Test
    void aRunStopsClaimingOnceItHasUsedItsTimeBudget() {
        List<UUID> eligible = eligibleUsers(5);
        MutableClock clock = new MutableClock(NOW);
        doAnswer(invocation -> {
            clock.advance(Duration.ofSeconds(30));
            return null;
        }).when(notifications).createSmartReturnPrompt(any());
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler slow = new SmartReturnScheduler(users, parking, notifications, clock, registry,
                true, true, "UTC", 2, 10, BUDGET, CRON, MAX_LATE);

        SmartReturnSchedulerTickSummary first = slow.sendMorningPrompts();

        // The first batch's two prompts use the 60 s: no second batch is claimed.
        assertThat(first.notificationsCreated()).isEqualTo(2);
        verify(users, times(1)).claimDuePrompts(any(LocalDate.class), any(), anyInt());
        assertThat(registry.counter(CAPPED, "reason", "time").count()).isEqualTo(1.0);

        slow.sendMorningPrompts();
        slow.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    /**
     * #756: a run that stops at a bound with no run left that day (10:55, the window's last) warns: the
     * users it leaves get no prompt today. Earlier caps, which the next run goes on from, stay at INFO.
     */
    @Test
    void aCappedLastRunOfTheDayWarnsThatUsersMayGoWithoutThePrompt() {
        eligibleUsers(5);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        scheduler(Instant.parse("2026-06-06T10:55:00Z"), 2, 2, registry).sendMorningPrompts();

        assertThat(warnings()).singleElement().satisfies(message -> assertThat(message)
                .contains("last run of the day")
                .contains("batches"));
        // #769: the alert rule SmartReturnMorningPromptUsersLeft reads this counter.
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "batches").count()).isEqualTo(1.0);
        assertThat(registry.counter(RUNS_FAILED).count()).isZero();
    }

    /** #769: the same for a last run that stops at its time budget. */
    @Test
    void aLastRunOfTheDayThatStopsAtItsTimeBudgetWarnsAndCounts() {
        eligibleUsers(5);
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T10:55:00Z"));
        doAnswer(invocation -> {
            clock.advance(Duration.ofSeconds(30));
            return null;
        }).when(notifications).createSmartReturnPrompt(any());
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        new SmartReturnScheduler(users, parking, notifications, clock, registry,
                true, true, "UTC", 2, 10, BUDGET, CRON, MAX_LATE).sendMorningPrompts();

        assertThat(warnings()).singleElement().satisfies(message -> assertThat(message)
                .contains("last run of the day")
                .contains("time"));
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "time").count()).isEqualTo(1.0);
    }

    /**
     * #769: the day's last run stops on a failure while its batch came back full, so users may be left, as after a
     * capped last run. They get no prompt today, and the log and the metric say so.
     */
    @Test
    void aFailedLastRunOfTheDayWarnsThatUsersMayGoWithoutThePrompt() {
        List<UUID> eligible = eligibleUsers(5);
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(0));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        SmartReturnSchedulerTickSummary summary =
                scheduler(Instant.parse("2026-06-06T10:55:00Z"), 2, 10, registry).sendMorningPrompts();

        assertThat(summary.failures()).isEqualTo(1);
        verify(notifications, never()).createSmartReturnPrompt(eligible.get(2));
        assertThat(warnings()).filteredOn(message -> message.contains("last run of the day")).singleElement()
                .satisfies(message -> assertThat(message)
                        .contains("on a failure")
                        .contains("users possibly left")
                        .contains("no prompt today"));
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isEqualTo(1.0);
        assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(1.0);
        assertThat(registry.counter(CAPPED, "reason", "batches").count()).isZero();
    }

    /** #769: a claim that fails in the day's last run leaves the users still due without the prompt today. */
    @Test
    void aClaimThatFailsInTheLastRunOfTheDayWarnsThatUsersMayBeLeft() {
        eligibleUsers(5, 2);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        scheduler(Instant.parse("2026-06-06T10:55:00Z"), 2, 10, registry).sendMorningPrompts();

        assertThat(warnings()).filteredOn(message -> message.contains("last run of the day")).singleElement()
                .satisfies(message -> assertThat(message).contains("on a failure"));
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isEqualTo(1.0);
        assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(1.0);
    }

    /**
     * #779: the day's last run fails on its first claim, on a morning whose runs had claimed every due user. It saw no
     * user, and no earlier run left users due, so it counts as {@code first_claim}, which the users-left alert leaves
     * out, and its WARN says so.
     */
    @Test
    void aLastRunWhoseFirstClaimFailsAfterTheMorningClaimedEveryoneCountsAsFirstClaim() {
        eligibleUsers(5, 4, 5); // the 10:50 and 10:55 runs' first claims, the fourth and fifth, fail
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T08:00:00Z"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler runs = scheduler(clock, 2, 2, registry);

        runs.sendMorningPrompts(); // 08:00: users 1-4 in two full batches, capped
        clock.set(Instant.parse("2026-06-06T08:05:00Z"));
        runs.sendMorningPrompts(); // 08:05: user 5 alone, a short batch: no one is left
        clock.set(Instant.parse("2026-06-06T10:50:00Z"));
        runs.sendMorningPrompts(); // 10:50: the first claim fails; that tells nothing about users due
        clock.set(Instant.parse("2026-06-06T10:55:00Z"));
        SmartReturnSchedulerTickSummary last = runs.sendMorningPrompts();

        assertThat(last.failures()).isEqualTo(1);
        assertThat(last.eligibleUsers()).isZero();
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isZero();
        assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(2.0);
        assertThat(warnings()).filteredOn(message -> message.contains("last run of the day")).singleElement()
                .satisfies(message -> assertThat(message)
                        .contains("first claim failed")
                        .contains("no earlier run"));
    }

    /**
     * #779: the same failed first claim after an earlier run of the day stopped with users due: they are still due,
     * so it counts as {@code failure}, and the users-left alert fires.
     */
    @Test
    void aLastRunWhoseFirstClaimFailsAfterARunThatLeftUsersDueCountsAsAFailure() {
        eligibleUsers(9, 3); // the 10:50 run's two claims answer; the third, the 10:55 run's first, fails
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T10:50:00Z"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler runs = scheduler(clock, 2, 2, registry);

        runs.sendMorningPrompts(); // 10:50: users 1-4, capped with 5 still due
        clock.set(Instant.parse("2026-06-06T10:55:00Z"));
        runs.sendMorningPrompts();

        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isZero();
        assertThat(warnings()).filteredOn(message -> message.contains("last run of the day")).singleElement()
                .satisfies(message -> assertThat(message).contains("on a failure").contains("users possibly left"));
    }

    /**
     * #779: an earlier run that fails after a full batch also leaves users due, as a capped one does. The last run's
     * failed first claim then counts as {@code failure}.
     */
    @Test
    void aLastRunWhoseFirstClaimFailsAfterARunThatFailedWithAFullBatchCountsAsAFailure() {
        List<UUID> eligible = eligibleUsers(9, 2); // the 10:55 run's first claim, the second, fails
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(0));
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T10:50:00Z"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler runs = scheduler(clock, 2, 10, registry);

        runs.sendMorningPrompts(); // 10:50: a prompt fails in the full batch of users 1-2; the run stops
        clock.set(Instant.parse("2026-06-06T10:55:00Z"));
        runs.sendMorningPrompts();

        assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(2.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isZero();
    }

    /**
     * #779: a failed first claim tells nothing about users due, so it leaves what an earlier run found alone. After a
     * capped 10:45 run and a failed first claim at 10:50, the last run's failed first claim still counts as
     * {@code failure}: the users the 10:45 run left are still due.
     */
    @Test
    void aFailedFirstClaimKeepsTheUsersAnEarlierRunLeftDue() {
        eligibleUsers(9, 3, 4); // the 10:45 run's two claims answer; the 10:50 and 10:55 first claims fail
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T10:45:00Z"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler runs = scheduler(clock, 2, 2, registry);

        runs.sendMorningPrompts(); // 10:45: users 1-4, capped with 5 still due
        clock.set(Instant.parse("2026-06-06T10:50:00Z"));
        runs.sendMorningPrompts(); // 10:50: the first claim fails
        clock.set(Instant.parse("2026-06-06T10:55:00Z"));
        runs.sendMorningPrompts(); // 10:55: the first claim fails again

        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isZero();
    }

    /**
     * #779: what an earlier run knew is for its own day. Users left due yesterday do not make today's failed first
     * claim a {@code failure}, and neither does a run this scheduler never saw, as after a restart.
     */
    @Test
    void usersLeftDueOnAnEarlierDayOrBeforeARestartDoNotCountForAFailedFirstClaim() {
        eligibleUsers(5, 3); // day 1's two claims answer; day 2's first claim fails
        MutableClock clock = new MutableClock(Instant.parse("2026-06-06T10:55:00Z"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler runs = scheduler(clock, 2, 2, registry);

        runs.sendMorningPrompts(); // day 1, 10:55: capped with user 5 left, the day's last run
        clock.set(Instant.parse("2026-06-07T10:55:00Z"));
        runs.sendMorningPrompts(); // day 2, 10:55: the first claim fails

        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "batches").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isEqualTo(1.0);
        assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isZero();

        // A scheduler that starts at the day's last run, as after a restart, knows of no earlier run.
        eligibleUsers(5, 1);
        SimpleMeterRegistry restarted = new SimpleMeterRegistry();
        scheduler(Instant.parse("2026-06-07T10:55:00Z"), 2, 2, restarted).sendMorningPrompts();

        assertThat(restarted.counter(LAST_RUNS_STOPPED_EARLY, "reason", "first_claim").count()).isEqualTo(1.0);
        assertThat(restarted.counter(LAST_RUNS_STOPPED_EARLY, "reason", "failure").count()).isZero();
    }

    /**
     * #769: a failed run with a run left that day, and a failed last run whose batch came back short, so that no
     * user is left, say nothing about users left. Both still count as failed runs.
     */
    @Test
    void failedRunsWithARunLeftThatDayOrAShortLastBatchDoNotWarnAboutUsersLeft() {
        List<UUID> eligible = eligibleUsers(3);
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(0));
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(2));
        SimpleMeterRegistry at0800 = new SimpleMeterRegistry();
        SimpleMeterRegistry at1055 = new SimpleMeterRegistry();

        scheduler(Instant.parse("2026-06-06T08:00:00Z"), 2, 10, at0800).sendMorningPrompts();
        scheduler(Instant.parse("2026-06-06T10:55:00Z"), 2, 10, at1055).sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        assertThat(warnings()).noneMatch(message -> message.contains("last run of the day"));
        for (SimpleMeterRegistry registry : List.of(at0800, at1055)) {
            assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(1.0);
            assertNoLastRunStoppedEarly(registry);
        }
    }

    /**
     * The 08:00 and 10:50 runs are capped with a run left that day, and the 10:55 run, the day's last, ends with a
     * short batch: no user is left, so none of the three warns.
     */
    @Test
    void cappedRunsWithARunLeftThatDayAndAShortLastRunStayQuiet() {
        eligibleUsers(9);
        SimpleMeterRegistry at0800 = new SimpleMeterRegistry();
        SimpleMeterRegistry at1050 = new SimpleMeterRegistry();
        SimpleMeterRegistry at1055 = new SimpleMeterRegistry();

        scheduler(Instant.parse("2026-06-06T08:00:00Z"), 2, 2, at0800).sendMorningPrompts();
        scheduler(Instant.parse("2026-06-06T10:50:00Z"), 2, 2, at1050).sendMorningPrompts();
        SmartReturnSchedulerTickSummary last =
                scheduler(Instant.parse("2026-06-06T10:55:00Z"), 2, 2, at1055).sendMorningPrompts();

        assertThat(at0800.counter(CAPPED, "reason", "batches").count()).isEqualTo(1.0);
        assertThat(at1050.counter(CAPPED, "reason", "batches").count()).isEqualTo(1.0);
        assertThat(at1055.counter(CAPPED, "reason", "batches").count()).isZero();
        assertThat(last.notificationsCreated()).isEqualTo(1);
        assertThat(warnings()).isEmpty();
        // #769: no early cap reaches the counter that SmartReturnMorningPromptUsersLeft reads.
        for (SimpleMeterRegistry registry : List.of(at0800, at1050, at1055)) {
            assertNoLastRunStoppedEarly(registry);
        }
    }

    /** {@code -} is Spring's "no schedule": the service still starts, and every capped run is the last one. */
    @Test
    void aDisabledScheduleStartsAndACappedRunWarns() {
        eligibleUsers(5);

        new SmartReturnScheduler(users, parking, notifications, Clock.fixed(Instant.parse("2026-06-06T08:00:00Z"),
                ZoneOffset.UTC), new SimpleMeterRegistry(), true, true, "UTC", 2, 2, BUDGET, "-", MAX_LATE)
                .sendMorningPrompts();

        assertThat(warnings()).singleElement().satisfies(message -> assertThat(message).contains("last run of the day"));
    }

    /**
     * #756: the run relies on user-service's day mark to stop and to prompt once a day. If a claim hands
     * out a user the run has already seen, the run prompts that user no second time, counts a failure and
     * stops, so one run can prompt a user at most once even if the mark is lost.
     */
    @Test
    void aClaimThatHandsOutAUserAgainStopsTheRunAndCountsAFailure() {
        List<UUID> users = sameUsersOnEveryClaim(5);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        SmartReturnSchedulerTickSummary summary = scheduler(NOW, 2, 10, registry).sendMorningPrompts();

        verify(this.users, times(2)).claimDuePrompts(any(LocalDate.class), any(), anyInt());
        verify(notifications, times(1)).createSmartReturnPrompt(users.get(0));
        verify(notifications, times(1)).createSmartReturnPrompt(users.get(1));
        verify(notifications, never()).createSmartReturnPrompt(users.get(2));
        assertThat(summary.notificationsCreated()).isEqualTo(2);
        assertThat(summary.failures()).isEqualTo(2);
        assertThat(registry.counter("parkio.smart_return.scheduler_failures_total").count()).isEqualTo(2.0);
        // #769: failed runs count runs, not failures.
        assertThat(registry.counter(RUNS_FAILED).count()).isEqualTo(1.0);
    }

    /** A batch with a repeated user and a new one: the new one is prompted (user-service marked it), then the run stops. */
    @Test
    void aBatchWithARepeatedAndANewUserPromptsTheNewOneAndStops() {
        List<UUID> all = List.of(UUID.fromString("00000000-0000-4000-8000-000000000001"),
                UUID.fromString("00000000-0000-4000-8000-000000000002"),
                UUID.fromString("00000000-0000-4000-8000-000000000003"));
        when(users.claimDuePrompts(any(LocalDate.class), any(), anyInt())).thenReturn(
                List.of(new SmartReturnUserClient.PromptCandidate(all.get(0)), new SmartReturnUserClient.PromptCandidate(all.get(1))),
                List.of(new SmartReturnUserClient.PromptCandidate(all.get(1)), new SmartReturnUserClient.PromptCandidate(all.get(2))));

        SmartReturnSchedulerTickSummary summary = scheduler(NOW, 2, 10, new SimpleMeterRegistry()).sendMorningPrompts();

        for (UUID user : all) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        verify(users, times(2)).claimDuePrompts(any(LocalDate.class), any(), anyInt());
        assertThat(summary.eligibleUsers()).isEqualTo(3);
        assertThat(summary.notificationsCreated()).isEqualTo(3);
        assertThat(summary.failures()).isEqualTo(1);
    }

    @Test
    void aBatchBoundOutsideOneToOneHundredIsRefused() {
        for (int bound : new int[] {0, 101}) {
            assertThatThrownBy(() -> scheduler(NOW, 2, bound, new SimpleMeterRegistry()))
                    .as("max batches " + bound)
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("morning-prompt-max-batches");
        }
    }

    @Test
    void aTimeBudgetOutsideItsBoundsIsRefused() {
        Duration[] outOfBounds = {Duration.ZERO, Duration.ofSeconds(-1), Duration.ofMinutes(5).plusSeconds(1)};
        for (Duration budget : outOfBounds) {
            assertThatThrownBy(() -> new SmartReturnScheduler(users, parking, notifications,
                    Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(), true, true, "UTC", 100, 10, budget, CRON,
                    MAX_LATE))
                    .as("budget " + budget)
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("morning-prompt-run-budget");
        }
    }

    /** user-service accepts a claim of 1 to 500 users; a batch size outside that fails at startup. */
    @Test
    void aBatchSizeOutsideWhatUserServiceAcceptsIsRefused() {
        for (int batchSize : new int[] {0, 501}) {
            assertThatThrownBy(() -> scheduler(NOW, batchSize, 10, new SimpleMeterRegistry()))
                    .as("batch size " + batchSize)
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("batch-size");
        }
    }

    /** A claim that fails after an earlier batch ends the run with what it did; the next run goes on. */
    @Test
    void aClaimThatFailsAfterAnEarlierBatchEndsTheRunWithWhatItDid() {
        List<UUID> eligible = eligibleUsers(5, 2);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler smallBatches = scheduler(NOW, 2, 10, registry);

        SmartReturnSchedulerTickSummary first = smallBatches.sendMorningPrompts();

        assertThat(first.eligibleUsers()).isEqualTo(2);
        assertThat(first.notificationsCreated()).isEqualTo(2);
        assertThat(first.failures()).isEqualTo(1);
        assertThat(registry.counter(CAPPED, "reason", "batches").count()).isZero();
        assertThat(registry.counter(CAPPED, "reason", "time").count()).isZero();

        smallBatches.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    @Test
    void featureFlagOffPreventsSchedulerWork() {
        SmartReturnScheduler disabled = new SmartReturnScheduler(users, parking, notifications,
                Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(),
                false, true, "UTC", 100, 10, BUDGET, CRON, MAX_LATE);

        SmartReturnSchedulerTickSummary morningSummary = disabled.sendMorningPrompts();
        SmartReturnSchedulerTickSummary returnSummary = disabled.runReturnChecks();

        assertThat(morningSummary.enabled()).isFalse();
        assertThat(returnSummary.enabled()).isFalse();
        verify(users, never()).claimDuePrompts(LocalDate.of(2026, 6, 6), null, 100);
        verify(users, never()).claimDueReturnChecks(NOW, 100);
    }

    @Test
    void returnCheckWithNoSpotsCompletesWithoutNotification() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, false);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate));
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5)).thenReturn(List.of());

        SmartReturnSchedulerTickSummary summary = scheduler.runReturnChecks();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.returnChecksClaimed()).isEqualTo(1);
        assertThat(summary.noSpots()).isEqualTo(1);
        assertThat(summary.notificationsCreated()).isZero();
        verify(notifications, never()).createSmartReturnParkingAvailable(user, "Konak", NOW.plusSeconds(900));
        verify(users).completeReturnCheck(user, CLAIMED_AT, false, NOW);
    }

    @Test
    void returnCheckUsesExpectedReturnAtMinusLeadMinutesClaimFromUserService() {
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of());

        scheduler.runReturnChecks();

        verify(users).claimDueReturnChecks(NOW, 100);
        verifyNoAvailabilityNotification();
    }

    @Test
    void returnCheckWithRealSpotCreatesNotificationAndCompletesSent() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, true);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate));
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        SmartReturnSchedulerTickSummary summary = scheduler.runReturnChecks();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.returnChecksClaimed()).isEqualTo(1);
        assertThat(summary.claimRetries()).isEqualTo(1);
        assertThat(summary.noSpots()).isZero();
        assertThat(summary.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnParkingAvailable(user, "Konak", NOW.plusSeconds(900));
        verify(users).completeReturnCheck(user, CLAIMED_AT, true, NOW);
    }

    @Test
    void returnCheckSendsEachCandidatesClaimBackWithItsCompletion() {
        // user-service applies a completion only while its claim is still the plan's current claim (#787).
        UUID noSpots = UUID.randomUUID();
        UUID spotFound = UUID.randomUUID();
        Instant retriedClaim = Instant.parse("2026-06-06T11:54:58.654321Z");
        when(users.claimDueReturnChecks(NOW, 100))
                .thenReturn(List.of(candidate(noSpots, false, CLAIMED_AT), candidate(spotFound, true, retriedClaim)));
        when(parking.searchNearby(noSpots, 38.4237, 27.1428, 1000, 5)).thenReturn(List.of());
        when(parking.searchNearby(spotFound, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        scheduler.runReturnChecks();

        verify(users).completeReturnCheck(noSpots, CLAIMED_AT, false, NOW);
        verify(users).completeReturnCheck(spotFound, retriedClaim, true, NOW);
    }

    @Test
    void returnCheckSendsNoClaimWhenTheCandidateHasNone() {
        // A candidate from an older user-service carries no claim.
        UUID user = UUID.randomUUID();
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate(user, false, null)));
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        scheduler.runReturnChecks();

        verify(notifications).createSmartReturnParkingAvailable(user, "Konak", NOW.plusSeconds(900));
        verify(users).completeReturnCheck(user, null, true, NOW);
    }

    /**
     * One candidate whose completion fails neither stops the others in the tick nor gets a second notification
     * when user-service hands the check out again: the notification is keyed by the user's expected return.
     */
    @Test
    void aFailingCandidateDoesNotStopTheOthersAndARetriedCheckIsKeyedToTheSameReturn() {
        UUID failing = UUID.randomUUID();
        UUID next = UUID.randomUUID();
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate(failing, false), candidate(next, false)));
        when(parking.searchNearby(any(), anyDouble(), anyDouble(), anyInt(), anyInt()))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));
        doThrow(new IllegalStateException("user-service restarting"))
                .when(users).completeReturnCheck(failing, CLAIMED_AT, true, NOW);

        SmartReturnSchedulerTickSummary summary = scheduler.runReturnChecks();

        assertThat(summary.failures()).isEqualTo(1);
        verify(users).completeReturnCheck(next, CLAIMED_AT, true, NOW);
        verify(notifications).createSmartReturnParkingAvailable(failing, "Konak", NOW.plusSeconds(900));
    }

    private void verifyNoAvailabilityNotification() {
        verify(notifications, never()).createSmartReturnParkingAvailable(any(), any(), any());
    }

    @Test
    void returnCheckProcessesEachClaimedCandidateOnce() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, false);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate), List.of());
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        scheduler.runReturnChecks();
        scheduler.runReturnChecks();

        verify(notifications, times(1)).createSmartReturnParkingAvailable(user, "Konak", NOW.plusSeconds(900));
        verify(users, times(1)).completeReturnCheck(user, CLAIMED_AT, true, NOW);
    }

    /**
     * FL-7: the check is handed out until the end of the day, so after an outage it can come hours after the planned
     * return. The user is home then: the check ends without a search and without a notice.
     */
    @Test
    void aCheckLongAfterThePlannedReturnEndsWithoutANotice() {
        UUID late = UUID.randomUUID();
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        when(users.claimDueReturnChecks(NOW, 100))
                .thenReturn(List.of(candidateBackAt(late, NOW.minus(Duration.ofHours(4)))));
        spotsNearEveryHome();

        SmartReturnSchedulerTickSummary summary = scheduler(NOW, 100, 10, registry).runReturnChecks();

        verifyNoAvailabilityNotification();
        verify(parking, never()).searchNearby(any(), anyDouble(), anyDouble(), anyInt(), anyInt());
        verify(users).completeReturnCheck(late, CLAIMED_AT, false, NOW);
        assertThat(registry.counter(TOO_LATE).count()).isEqualTo(1.0);
        assertThat(registry.counter("parkio.smart_return.return_checks_no_spots_total").count()).isZero();
        assertThat(summary.returnChecksClaimed()).isEqualTo(1);
        assertThat(summary.tooLate()).isEqualTo(1);
        assertThat(summary.noSpots()).isZero();
        assertThat(summary.notificationsCreated()).isZero();
        assertThat(summary.failures()).isZero();
    }

    @Test
    void aCheckUpToTheLimitAfterThePlannedReturnStillLooksForSpots() {
        UUID atTheLimit = UUID.randomUUID();
        UUID withoutATime = UUID.randomUUID();
        Instant limit = NOW.minus(MAX_LATE);
        when(users.claimDueReturnChecks(NOW, 100))
                .thenReturn(List.of(candidateBackAt(atTheLimit, limit), candidateBackAt(withoutATime, null)));
        spotsNearEveryHome();

        scheduler.runReturnChecks();

        verify(notifications).createSmartReturnParkingAvailable(atTheLimit, "Konak", limit);
        verify(notifications).createSmartReturnParkingAvailable(withoutATime, "Konak", null);
    }

    /** A slow tick: the time that counts is the one at which a candidate has its turn, not the start of the tick. */
    @Test
    void aCandidateThatGrowsTooLateWhileItsTickRunsGetsNoNotice() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        Instant limit = NOW.minus(MAX_LATE);
        MutableClock clock = new MutableClock(NOW);
        when(users.claimDueReturnChecks(NOW, 100))
                .thenReturn(List.of(candidateBackAt(first, limit), candidateBackAt(second, limit)));
        when(parking.searchNearby(any(), anyDouble(), anyDouble(), anyInt(), anyInt())).thenAnswer(invocation -> {
            clock.advance(Duration.ofSeconds(10));
            return List.of(spot());
        });

        SmartReturnSchedulerTickSummary summary =
                scheduler(clock, 100, 10, new SimpleMeterRegistry()).runReturnChecks();

        verify(notifications).createSmartReturnParkingAvailable(first, "Konak", limit);
        verify(notifications, never()).createSmartReturnParkingAvailable(second, "Konak", limit);
        // Completed with the time it was given up at, so that the apps can tell it from a check that found nothing.
        verify(users).completeReturnCheck(second, CLAIMED_AT, false, NOW.plusSeconds(10));
        assertThat(summary.notificationsCreated()).isEqualTo(1);
        assertThat(summary.tooLate()).isEqualTo(1);
    }

    @Test
    void aLimitOfZeroOrLessIsRefused() {
        for (Duration limit : new Duration[] {Duration.ZERO, Duration.ofMinutes(-1), null}) {
            assertThatThrownBy(() -> new SmartReturnScheduler(users, parking, notifications,
                    Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(),
                    true, true, "UTC", 100, 10, BUDGET, CRON, limit))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("parkio.smart-return.scheduler.return-check-max-late");
        }
    }

    private void spotsNearEveryHome() {
        when(parking.searchNearby(any(), anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(spot()));
    }

    private static SmartReturnParkingClient.NearbySpot spot() {
        return new SmartReturnParkingClient.NearbySpot(UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900));
    }

    private static SmartReturnUserClient.ReturnCheckCandidate candidateBackAt(UUID user, Instant expectedReturnAt) {
        return new SmartReturnUserClient.ReturnCheckCandidate(
                user, 38.4237, 27.1428, "Saved home area", 1000, expectedReturnAt, false, CLAIMED_AT);
    }

    private SmartReturnScheduler scheduler(Instant now, int batchSize) {
        return scheduler(now, batchSize, 10, new SimpleMeterRegistry());
    }

    private SmartReturnScheduler scheduler(Instant now, int batchSize, int maxBatches, MeterRegistry registry) {
        return scheduler(Clock.fixed(now, ZoneOffset.UTC), batchSize, maxBatches, registry);
    }

    /** One scheduler for several runs, as Spring keeps it; the test moves the clock between them. */
    private SmartReturnScheduler scheduler(Clock clock, int batchSize, int maxBatches, MeterRegistry registry) {
        return new SmartReturnScheduler(users, parking, notifications, clock, registry,
                true, true, "UTC", batchSize, maxBatches, BUDGET, CRON, MAX_LATE);
    }

    /**
     * Eligible users behind user-service's claim: each claim returns up to {@code limit} users not yet
     * prompted on that day, in a fixed order, and marks them for the day.
     */
    private List<UUID> eligibleUsers(int count) {
        return eligibleUsers(count, new int[0]);
    }

    /** As {@link #eligibleUsers(int)}; the claims numbered {@code failingCalls} (from 1) fail. */
    private List<UUID> eligibleUsers(int count, int... failingCalls) {
        Set<Integer> failing = IntStream.of(failingCalls).boxed().collect(Collectors.toSet());
        Map<UUID, LocalDate> promptedOn = new LinkedHashMap<>();
        for (int n = 1; n <= count; n++) {
            promptedOn.put(UUID.fromString("00000000-0000-4000-8000-%012d".formatted(n)), null);
        }
        AtomicInteger calls = new AtomicInteger();
        when(users.claimDuePrompts(any(LocalDate.class), any(), anyInt())).thenAnswer(invocation -> {
            if (failing.contains(calls.incrementAndGet())) {
                throw new IllegalStateException("synthetic claim failure");
            }
            LocalDate day = invocation.getArgument(0);
            int limit = invocation.getArgument(2);
            List<SmartReturnUserClient.PromptCandidate> claimed = new ArrayList<>();
            for (Map.Entry<UUID, LocalDate> user : promptedOn.entrySet()) {
                if (claimed.size() == limit) {
                    break;
                }
                if (!day.equals(user.getValue())) {
                    user.setValue(day);
                    claimed.add(new SmartReturnUserClient.PromptCandidate(user.getKey()));
                }
            }
            return claimed;
        });
        return List.copyOf(promptedOn.keySet());
    }

    /** user-service without its day mark: every claim hands out the first {@code limit} users again. */
    private List<UUID> sameUsersOnEveryClaim(int count) {
        List<UUID> all = new ArrayList<>();
        for (int n = 1; n <= count; n++) {
            all.add(UUID.fromString("00000000-0000-4000-8000-%012d".formatted(n)));
        }
        when(users.claimDuePrompts(any(LocalDate.class), any(), anyInt())).thenAnswer(invocation -> all.stream()
                .limit(invocation.<Integer>getArgument(2))
                .map(SmartReturnUserClient.PromptCandidate::new)
                .toList());
        return List.copyOf(all);
    }

    private static void assertNoLastRunStoppedEarly(SimpleMeterRegistry registry) {
        for (String reason : List.of("batches", "time", "failure", "first_claim")) {
            assertThat(registry.counter(LAST_RUNS_STOPPED_EARLY, "reason", reason).count()).as(reason).isZero();
        }
    }

    private List<String> warnings() {
        return logged.list.stream()
                .filter(event -> event.getLevel() == Level.WARN)
                .map(ILoggingEvent::getFormattedMessage)
                .toList();
    }

    /** A clock the test moves forward. */
    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration step) {
            now = now.plus(step);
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
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    private static SmartReturnUserClient.ReturnCheckCandidate candidate(UUID user, boolean claimRetried) {
        return candidate(user, claimRetried, CLAIMED_AT);
    }

    private static SmartReturnUserClient.ReturnCheckCandidate candidate(UUID user, boolean claimRetried,
                                                                        Instant claimedAt) {
        return new SmartReturnUserClient.ReturnCheckCandidate(
                user, 38.4237, 27.1428, "Saved home area", 1000, NOW.plusSeconds(900), claimRetried, claimedAt);
    }
}
