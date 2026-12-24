package com.parkio.notification.infrastructure.smartreturn;

import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.infrastructure.config.SmartReturnSchedulingConfig;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Component;

/**
 * Smart Return V1 scheduler. It stores no home location locally: due work is claimed
 * from user-service, parking availability is read from parking-service, and normal
 * notifications are created only when real nearby spots exist.
 *
 * <p>The morning prompt runs every 5 minutes through the morning (#732). Each run claims due users in
 * batches until a batch comes back short. A batch goes on behind the last user of the one before, or the
 * database would pass over everyone claimed already each time (DB-14); a run begins at the front, where users
 * who became due since the last run can stand. It claims no more after {@code morning-prompt-max-batches}
 * batches, or once it has run for {@code morning-prompt-run-budget}, because it holds the Smart Return
 * scheduler thread, which the return checks share. The batch in progress is still
 * finished: its users are already claimed. A slow user-service stretches it, since each prompt's locale
 * lookup can wait out its read timeout. user-service marks each claimed user for the day, so a later run,
 * or a retried one, reaches only the users not prompted yet, and no user is prompted twice on a day.
 *
 * <p>A run with no run left that day warns when it stops before a batch comes back short, at a bound (#756) or
 * on a failure (#769): the users it leaves get no prompt today. Such a run also counts in
 * {@code morning_prompt_last_runs_stopped_early_total}, which an alert rule reads; an earlier run that stops
 * early does not, since the next run goes on. A last run whose first claim fails saw no user (#779). It counts as
 * a failure only if users that an earlier run left due that day are still due, as far as this scheduler knows: that
 * run stopped with a full batch, and no later batch came back short. Otherwise it counts as {@code first_claim},
 * which the alert leaves out. With the schedule disabled ({@code -}), no run is left on any day, so every such run
 * warns. A run also never prompts a user twice itself: a claim that hands out a user the run has already seen
 * counts as a failure and stops the run, even if user-service's day mark were lost.
 *
 * <p>A return check that has its turn more than {@code return-check-max-late} after the planned return ends without a
 * search and without a notice (FL-7). user-service hands a check out until the end of the return's day, so after an
 * outage it can come hours after the user is home.
 */
@Component
public class SmartReturnScheduler {

    private static final Logger log = LoggerFactory.getLogger(SmartReturnScheduler.class);

    /** The claim sizes user-service accepts. */
    static final int MAX_BATCH_SIZE = 500;
    static final int MAX_PROMPT_BATCHES_PER_RUN = 100;
    /** At most the 5 minutes between two runs of the default schedule. */
    static final Duration MAX_PROMPT_RUN_BUDGET = Duration.ofMinutes(5);
    static final String PROMPT_RUNS_CAPPED = "parkio.smart_return.morning_prompt_runs_capped_total";
    static final String PROMPT_RUNS_FAILED = "parkio.smart_return.morning_prompt_runs_failed_total";
    static final String PROMPT_LAST_RUNS_STOPPED_EARLY =
            "parkio.smart_return.morning_prompt_last_runs_stopped_early_total";
    static final String RETURN_CHECKS_TOO_LATE = "parkio.smart_return.return_checks_too_late_total";
    /**
     * The reason of a last run whose first claim failed while no users that an earlier run left due that day were still
     * due, as far as this scheduler knows (#779).
     */
    static final String FIRST_CLAIM = "first_claim";
    /** The default schedule, for {@code @Value} and {@code @Scheduled} alike: every 5 minutes from 08:00 to 10:55. */
    static final String DEFAULT_MORNING_PROMPT_CRON = "0 */5 8-10 * * *";

    private final SmartReturnUserClient userClient;
    private final SmartReturnParkingClient parkingClient;
    private final NotificationApplicationService notifications;
    private final Clock clock;
    private final boolean enabled;
    private final ZoneId promptZone;
    private final int batchSize;
    private final int maxPromptBatchesPerRun;
    private final Duration promptRunBudget;
    private final Duration returnCheckMaxLate;
    /** Null when the schedule is disabled ({@code -}). */
    private final CronExpression promptSchedule;
    private final Counter promptsSent;
    private final Counter promptRunsCappedByBatches;
    private final Counter promptRunsCappedByTime;
    private final Counter promptRunsFailed;
    /** By reason: {@code batches}, {@code time}, {@code failure} or {@code first_claim}. */
    private final Map<String, Counter> lastPromptRunsStoppedEarly;
    /**
     * The prompt day on which a run last stopped with a full batch, at a bound or on a failure, so that users may be
     * left due. A run whose batch comes back short clears it; a run whose first claim fails learns nothing. Kept in
     * memory only: after a restart no earlier run is known (#779).
     */
    private volatile LocalDate usersLeftDueOn;
    private final Counter checksStarted;
    private final Counter notificationsSent;
    private final Counter noSpots;
    private final Counter checksTooLate;
    private final Counter claimsRetried;
    private final Counter failures;

    public SmartReturnScheduler(
            SmartReturnUserClient userClient,
            SmartReturnParkingClient parkingClient,
            NotificationApplicationService notifications,
            Clock clock,
            MeterRegistry registry,
            @Value("${parkio.smart-return.enabled:false}") boolean featureEnabled,
            @Value("${parkio.smart-return.scheduler.enabled:false}") boolean schedulerEnabled,
            @Value("${parkio.smart-return.scheduler.zone:Europe/Istanbul}") String zone,
            @Value("${parkio.smart-return.scheduler.batch-size:100}") int batchSize,
            @Value("${parkio.smart-return.scheduler.morning-prompt-max-batches:10}") int maxPromptBatchesPerRun,
            @Value("${parkio.smart-return.scheduler.morning-prompt-run-budget:60s}") Duration promptRunBudget,
            @Value("${parkio.smart-return.scheduler.morning-prompt-cron:" + DEFAULT_MORNING_PROMPT_CRON + "}")
                    String promptCron,
            @Value("${parkio.smart-return.scheduler.return-check-max-late:60m}") Duration returnCheckMaxLate) {
        if (batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
            throw new IllegalArgumentException("parkio.smart-return.scheduler.batch-size must be from 1 to "
                    + MAX_BATCH_SIZE + ", the claim sizes user-service accepts, got " + batchSize);
        }
        if (maxPromptBatchesPerRun < 1 || maxPromptBatchesPerRun > MAX_PROMPT_BATCHES_PER_RUN) {
            throw new IllegalArgumentException("parkio.smart-return.scheduler.morning-prompt-max-batches"
                    + " must be from 1 to " + MAX_PROMPT_BATCHES_PER_RUN + ", got " + maxPromptBatchesPerRun);
        }
        if (promptRunBudget == null || promptRunBudget.isNegative() || promptRunBudget.isZero()
                || promptRunBudget.compareTo(MAX_PROMPT_RUN_BUDGET) > 0) {
            throw new IllegalArgumentException("parkio.smart-return.scheduler.morning-prompt-run-budget"
                    + " must be greater than 0 and at most " + MAX_PROMPT_RUN_BUDGET + ", got " + promptRunBudget);
        }
        if (returnCheckMaxLate == null || returnCheckMaxLate.isNegative() || returnCheckMaxLate.isZero()) {
            throw new IllegalArgumentException("parkio.smart-return.scheduler.return-check-max-late"
                    + " must be greater than 0, got " + returnCheckMaxLate);
        }
        this.userClient = userClient;
        this.parkingClient = parkingClient;
        this.notifications = notifications;
        this.clock = clock;
        this.enabled = featureEnabled && schedulerEnabled;
        this.promptZone = ZoneId.of(zone);
        this.batchSize = batchSize;
        this.maxPromptBatchesPerRun = maxPromptBatchesPerRun;
        this.promptRunBudget = promptRunBudget;
        this.returnCheckMaxLate = returnCheckMaxLate;
        this.promptSchedule = Scheduled.CRON_DISABLED.equals(promptCron) ? null : CronExpression.parse(promptCron);
        this.promptsSent = Counter.builder("parkio.smart_return.morning_prompts_sent_total").register(registry);
        this.promptRunsCappedByBatches = promptRunsCapped(registry, "batches");
        this.promptRunsCappedByTime = promptRunsCapped(registry, "time");
        this.promptRunsFailed = Counter.builder(PROMPT_RUNS_FAILED)
                .description("Morning prompt runs with a failure: a failed claim or prompt, or a user handed out twice;"
                        + " the run claims no more, and a later run that day goes on")
                .register(registry);
        this.lastPromptRunsStoppedEarly = Map.of(
                "batches", lastPromptRunsStoppedEarly(registry, "batches"),
                "time", lastPromptRunsStoppedEarly(registry, "time"),
                "failure", lastPromptRunsStoppedEarly(registry, "failure"),
                FIRST_CLAIM, lastPromptRunsStoppedEarly(registry, FIRST_CLAIM));
        this.checksStarted = Counter.builder("parkio.smart_return.return_checks_started_total").register(registry);
        this.notificationsSent = Counter.builder("parkio.smart_return.return_notifications_sent_total").register(registry);
        this.noSpots = Counter.builder("parkio.smart_return.return_checks_no_spots_total").register(registry);
        this.checksTooLate = Counter.builder(RETURN_CHECKS_TOO_LATE)
                .description("Return checks that had their turn too long after the planned return: ended without a"
                        + " search and without a notice")
                .register(registry);
        this.claimsRetried = Counter.builder("parkio.smart_return.return_check_claims_retried_total").register(registry);
        this.failures = Counter.builder("parkio.smart_return.scheduler_failures_total").register(registry);
    }

    @Scheduled(cron = "${parkio.smart-return.scheduler.morning-prompt-cron:" + DEFAULT_MORNING_PROMPT_CRON + "}",
            zone = "${parkio.smart-return.scheduler.zone:Europe/Istanbul}",
            scheduler = SmartReturnSchedulingConfig.SMART_RETURN_SCHEDULER)
    public SmartReturnSchedulerTickSummary sendMorningPrompts() {
        if (!enabled) {
            SmartReturnSchedulerTickSummary summary = SmartReturnSchedulerTickSummary.disabled();
            log.debug("Smart Return morning prompt tick skipped: {}", summary);
            return summary;
        }
        Instant started = clock.instant();
        LocalDate promptDate = LocalDate.now(clock.withZone(promptZone));
        int claimed = 0;
        int notificationsCreated = 0;
        int failed = 0;
        int batches = 0;
        boolean fullBatch = true;
        boolean outOfTime = false;
        UUID lastClaimed = null;
        Set<UUID> seen = new HashSet<>();
        try {
            while (fullBatch && failed == 0 && batches < maxPromptBatchesPerRun) {
                if (batches > 0 && Duration.between(started, clock.instant()).compareTo(promptRunBudget) >= 0) {
                    outOfTime = true;
                    break;
                }
                List<SmartReturnUserClient.PromptCandidate> candidates =
                        userClient.claimDuePrompts(promptDate, lastClaimed, batchSize);
                batches++;
                for (SmartReturnUserClient.PromptCandidate candidate : candidates) {
                    if (!seen.add(candidate.userId())) {
                        // Handed out again in this run: never prompt twice; the failure stops the run.
                        failed++;
                        failures.increment();
                        log.warn("Smart Return morning prompt: user-service handed out {} twice in one run;"
                                + " the run stops", candidate.userId());
                        continue;
                    }
                    claimed++;
                    // A claimed user is marked for the day: one failure must not drop the rest of the batch.
                    try {
                        notifications.createSmartReturnPrompt(candidate.userId());
                        notificationsCreated++;
                        promptsSent.increment();
                    } catch (RuntimeException ex) {
                        failed++;
                        failures.increment();
                        log.warn("Smart Return morning prompt failed for {}", candidate.userId(), ex);
                    }
                }
                fullBatch = candidates.size() >= batchSize;
                if (fullBatch) {
                    lastClaimed = candidates.getLast().userId();
                }
            }
        } catch (RuntimeException ex) {
            failed++;
            failures.increment();
            log.warn("Smart Return morning prompt tick failed", ex);
        }
        // Capped: the run stopped with a full last batch, so users may be left for the next run.
        String capped = "no";
        if (outOfTime) {
            capped = "time";
            promptRunsCappedByTime.increment();
        } else if (failed == 0 && fullBatch && batches >= maxPromptBatchesPerRun) {
            capped = "batches";
            promptRunsCappedByBatches.increment();
        }
        if (failed > 0) {
            promptRunsFailed.increment();
        }
        // Users may be left when the run stopped before a batch came back short: at a bound, or on a failure (#769).
        // A run whose first claim failed saw no user. It counts as a failure only after an earlier run of the day
        // left users due; otherwise as first_claim, which the users-left alert leaves out (#779).
        boolean firstClaimFailed = batches == 0 && failed > 0;
        String stoppedEarly;
        if (!"no".equals(capped)) {
            stoppedEarly = capped;
        } else if (firstClaimFailed) {
            stoppedEarly = promptDate.equals(usersLeftDueOn) ? "failure" : FIRST_CLAIM;
        } else {
            stoppedEarly = failed > 0 && fullBatch ? "failure" : null;
        }
        if (!fullBatch) {
            usersLeftDueOn = null; // a batch came back short: no one was left due
        } else if (stoppedEarly != null && !firstClaimFailed) {
            usersLeftDueOn = promptDate; // it stopped with a full batch: users may be left due
        }
        SmartReturnSchedulerTickSummary summary = new SmartReturnSchedulerTickSummary(
                true, claimed, claimed, 0, 0, 0, 0, notificationsCreated, failed);
        if (stoppedEarly != null && isLastRunOfTheDay(promptDate)) {
            lastPromptRunsStoppedEarly.get(stoppedEarly).increment();
            if (FIRST_CLAIM.equals(stoppedEarly)) {
                log.warn("Smart Return morning prompt: the last run of the day claimed no one, as its first claim"
                        + " failed. As far as this scheduler knows, no users were still due: no earlier run today"
                        + " stopped with a full batch, or a later batch came back short. Users due since, if any, get"
                        + " no prompt today. See the failure logged before this line: {}, batches={}", summary, batches);
            } else if ("failure".equals(stoppedEarly)) {
                log.warn("Smart Return morning prompt: the last run of the day stopped on a failure with users"
                        + " possibly left; they get no prompt today. See the failure logged before this line: {},"
                        + " batches={}", summary, batches);
            } else {
                log.warn("Smart Return morning prompt: the last run of the day stopped at its {} bound with users"
                        + " possibly left; they get no prompt today. Raise the batch size, the bound or the budget:"
                        + " {}, batches={}", capped, summary, batches);
            }
        } else {
            log.info("Smart Return morning prompt tick completed: {}, batches={}, capped={}", summary, batches, capped);
        }
        return summary;
    }

    /** No run of the morning schedule is left on {@code promptDate}, counted from now, as Spring schedules it. */
    private boolean isLastRunOfTheDay(LocalDate promptDate) {
        if (promptSchedule == null) {
            return true;
        }
        ZonedDateTime next = promptSchedule.next(ZonedDateTime.ofInstant(clock.instant(), promptZone));
        return next == null || !next.toLocalDate().equals(promptDate);
    }

    @Scheduled(fixedDelayString = "${parkio.smart-return.scheduler.return-check-fixed-delay-ms:60000}",
            scheduler = SmartReturnSchedulingConfig.SMART_RETURN_SCHEDULER)
    public SmartReturnSchedulerTickSummary runReturnChecks() {
        if (!enabled) {
            SmartReturnSchedulerTickSummary summary = SmartReturnSchedulerTickSummary.disabled();
            log.debug("Smart Return return-check tick skipped: {}", summary);
            return summary;
        }
        Instant now = clock.instant();
        try {
            List<SmartReturnUserClient.ReturnCheckCandidate> due = userClient.claimDueReturnChecks(now, batchSize);
            int claimRetryCount = 0;
            int noSpotCount = 0;
            int tooLateCount = 0;
            int notificationCount = 0;
            int failed = 0;
            for (SmartReturnUserClient.ReturnCheckCandidate candidate : due) {
                checksStarted.increment();
                if (candidate.claimRetried()) {
                    claimRetryCount++;
                    claimsRetried.increment();
                }
                // Each candidate is claimed already: one failure must not leave the rest of the batch to the claim TTL.
                try {
                    switch (handleReturnCheck(candidate, now)) {
                        case NO_SPOTS -> noSpotCount++;
                        case TOO_LATE -> tooLateCount++;
                        case NOTIFICATION_CREATED -> notificationCount++;
                    }
                } catch (RuntimeException ex) {
                    failed++;
                    failures.increment();
                    log.warn("Smart Return return check failed for {}", candidate.userId(), ex);
                }
            }
            SmartReturnSchedulerTickSummary summary = new SmartReturnSchedulerTickSummary(
                    true, due.size(), 0, due.size(), claimRetryCount, noSpotCount, tooLateCount, notificationCount,
                    failed);
            log.info("Smart Return return-check tick completed: {}", summary);
            return summary;
        } catch (RuntimeException ex) {
            failures.increment();
            log.warn("Smart Return return-check tick failed", ex);
            return new SmartReturnSchedulerTickSummary(true, 0, 0, 0, 0, 0, 0, 0, 1);
        }
    }

    private static Counter promptRunsCapped(MeterRegistry registry, String reason) {
        return Counter.builder(PROMPT_RUNS_CAPPED)
                .description("Morning prompt runs that stopped at their batch bound or time budget with users"
                        + " possibly left; a later run that day goes on, and after the day's last run they get no prompt")
                .tag("reason", reason)
                .register(registry);
    }

    private static Counter lastPromptRunsStoppedEarly(MeterRegistry registry, String reason) {
        return Counter.builder(PROMPT_LAST_RUNS_STOPPED_EARLY)
                .description("The day's last morning prompt runs that stopped at their batch bound or time budget, or"
                        + " on a failure, with users possibly left; those users get no prompt that day. first_claim:"
                        + " its first claim failed, and no users that an earlier run left due that day were still due")
                .tag("reason", reason)
                .register(registry);
    }

    private ReturnCheckResult handleReturnCheck(SmartReturnUserClient.ReturnCheckCandidate candidate, Instant now) {
        Instant turn = clock.instant();
        if (candidate.expectedReturnAt() != null
                && candidate.expectedReturnAt().plus(returnCheckMaxLate).isBefore(turn)) {
            // Completed, or user-service would hand it out again. With the time of this turn, which tells the apps
            // that nobody looked for spots.
            userClient.completeReturnCheck(candidate.userId(), candidate.claimedAt(), false, turn);
            checksTooLate.increment();
            return ReturnCheckResult.TOO_LATE;
        }
        List<SmartReturnParkingClient.NearbySpot> spots = parkingClient.searchNearby(
                candidate.userId(), candidate.homeLatitude(), candidate.homeLongitude(), candidate.radiusMeters(), 5);
        if (spots.isEmpty()) {
            userClient.completeReturnCheck(candidate.userId(), candidate.claimedAt(), false, now);
            noSpots.increment();
            return ReturnCheckResult.NO_SPOTS;
        }
        String label = spots.get(0).addressText();
        notifications.createSmartReturnParkingAvailable(candidate.userId(), label, candidate.expectedReturnAt());
        userClient.completeReturnCheck(candidate.userId(), candidate.claimedAt(), true, now);
        notificationsSent.increment();
        return ReturnCheckResult.NOTIFICATION_CREATED;
    }

    private enum ReturnCheckResult {
        NO_SPOTS,
        TOO_LATE,
        NOTIFICATION_CREATED
    }
}
