package com.parkio.notification.infrastructure.smartreturn;

import com.parkio.notification.application.NotificationApplicationService;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Smart Return V1 scheduler. It stores no home location locally: due work is claimed
 * from user-service, parking availability is read from parking-service, and normal
 * notifications are created only when real nearby spots exist.
 *
 * <p>The morning prompt runs every 5 minutes through the morning (#732). Each run claims due users in
 * batches until a batch comes back short. It claims no more after {@code morning-prompt-max-batches}
 * batches, or once it has run for {@code morning-prompt-run-budget}, because it holds the default
 * scheduler thread, which the outbox relay and the return checks share. The batch in progress is still
 * finished: its users are already claimed. A slow user-service stretches it, since each prompt's locale
 * lookup can wait out its read timeout. user-service marks each claimed user for the day, so a later run,
 * or a retried one, reaches only the users not prompted yet, and no user is prompted twice on a day.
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

    private final SmartReturnUserClient userClient;
    private final SmartReturnParkingClient parkingClient;
    private final NotificationApplicationService notifications;
    private final Clock clock;
    private final boolean enabled;
    private final ZoneId promptZone;
    private final int batchSize;
    private final int maxPromptBatchesPerRun;
    private final Duration promptRunBudget;
    private final Counter promptsSent;
    private final Counter promptRunsCappedByBatches;
    private final Counter promptRunsCappedByTime;
    private final Counter checksStarted;
    private final Counter notificationsSent;
    private final Counter noSpots;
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
            @Value("${parkio.smart-return.scheduler.morning-prompt-run-budget:60s}") Duration promptRunBudget) {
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
        this.userClient = userClient;
        this.parkingClient = parkingClient;
        this.notifications = notifications;
        this.clock = clock;
        this.enabled = featureEnabled && schedulerEnabled;
        this.promptZone = ZoneId.of(zone);
        this.batchSize = batchSize;
        this.maxPromptBatchesPerRun = maxPromptBatchesPerRun;
        this.promptRunBudget = promptRunBudget;
        this.promptsSent = Counter.builder("parkio.smart_return.morning_prompts_sent_total").register(registry);
        this.promptRunsCappedByBatches = promptRunsCapped(registry, "batches");
        this.promptRunsCappedByTime = promptRunsCapped(registry, "time");
        this.checksStarted = Counter.builder("parkio.smart_return.return_checks_started_total").register(registry);
        this.notificationsSent = Counter.builder("parkio.smart_return.return_notifications_sent_total").register(registry);
        this.noSpots = Counter.builder("parkio.smart_return.return_checks_no_spots_total").register(registry);
        this.claimsRetried = Counter.builder("parkio.smart_return.return_check_claims_retried_total").register(registry);
        this.failures = Counter.builder("parkio.smart_return.scheduler_failures_total").register(registry);
    }

    @Scheduled(cron = "${parkio.smart-return.scheduler.morning-prompt-cron:0 */5 8-10 * * *}",
            zone = "${parkio.smart-return.scheduler.zone:Europe/Istanbul}")
    public SmartReturnSchedulerTickSummary sendMorningPrompts() {
        if (!enabled) {
            SmartReturnSchedulerTickSummary summary = SmartReturnSchedulerTickSummary.disabled();
            log.info("Smart Return morning prompt tick skipped: {}", summary);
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
        try {
            while (fullBatch && failed == 0 && batches < maxPromptBatchesPerRun) {
                if (batches > 0 && Duration.between(started, clock.instant()).compareTo(promptRunBudget) >= 0) {
                    outOfTime = true;
                    break;
                }
                List<SmartReturnUserClient.PromptCandidate> candidates = userClient.claimDuePrompts(promptDate, batchSize);
                batches++;
                claimed += candidates.size();
                for (SmartReturnUserClient.PromptCandidate candidate : candidates) {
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
        SmartReturnSchedulerTickSummary summary = new SmartReturnSchedulerTickSummary(
                true, claimed, claimed, 0, 0, 0, notificationsCreated, failed);
        log.info("Smart Return morning prompt tick completed: {}, batches={}, capped={}", summary, batches, capped);
        return summary;
    }

    @Scheduled(fixedDelayString = "${parkio.smart-return.scheduler.return-check-fixed-delay-ms:60000}")
    public SmartReturnSchedulerTickSummary runReturnChecks() {
        if (!enabled) {
            SmartReturnSchedulerTickSummary summary = SmartReturnSchedulerTickSummary.disabled();
            log.info("Smart Return return-check tick skipped: {}", summary);
            return summary;
        }
        Instant now = clock.instant();
        try {
            List<SmartReturnUserClient.ReturnCheckCandidate> due = userClient.claimDueReturnChecks(now, batchSize);
            int claimRetryCount = 0;
            int noSpotCount = 0;
            int notificationCount = 0;
            for (SmartReturnUserClient.ReturnCheckCandidate candidate : due) {
                checksStarted.increment();
                if (candidate.claimRetried()) {
                    claimRetryCount++;
                    claimsRetried.increment();
                }
                ReturnCheckResult result = handleReturnCheck(candidate, now);
                if (result == ReturnCheckResult.NO_SPOTS) {
                    noSpotCount++;
                } else {
                    notificationCount++;
                }
            }
            SmartReturnSchedulerTickSummary summary = new SmartReturnSchedulerTickSummary(
                    true, due.size(), 0, due.size(), claimRetryCount, noSpotCount, notificationCount, 0);
            log.info("Smart Return return-check tick completed: {}", summary);
            return summary;
        } catch (RuntimeException ex) {
            failures.increment();
            log.warn("Smart Return return-check tick failed", ex);
            return new SmartReturnSchedulerTickSummary(true, 0, 0, 0, 0, 0, 0, 1);
        }
    }

    private static Counter promptRunsCapped(MeterRegistry registry, String reason) {
        return Counter.builder(PROMPT_RUNS_CAPPED)
                .description("Morning prompt runs that stopped at their batch bound or time budget with users"
                        + " possibly left; the next run goes on")
                .tag("reason", reason)
                .register(registry);
    }

    private ReturnCheckResult handleReturnCheck(SmartReturnUserClient.ReturnCheckCandidate candidate, Instant now) {
        List<SmartReturnParkingClient.NearbySpot> spots = parkingClient.searchNearby(
                candidate.userId(), candidate.homeLatitude(), candidate.homeLongitude(), candidate.radiusMeters(), 5);
        if (spots.isEmpty()) {
            userClient.completeReturnCheck(candidate.userId(), false, now);
            noSpots.increment();
            return ReturnCheckResult.NO_SPOTS;
        }
        String label = spots.get(0).addressText();
        notifications.createSmartReturnParkingAvailable(candidate.userId(), label);
        userClient.completeReturnCheck(candidate.userId(), true, now);
        notificationsSent.increment();
        return ReturnCheckResult.NOTIFICATION_CREATED;
    }

    private enum ReturnCheckResult {
        NO_SPOTS,
        NOTIFICATION_CREATED
    }
}
