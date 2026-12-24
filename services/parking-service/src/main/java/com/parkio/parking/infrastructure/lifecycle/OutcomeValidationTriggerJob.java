package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.OutcomeValidationApplicationService;
import com.parkio.parking.application.outcome.OutcomeProcessingResult;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort.LockedTrigger;
import com.parkio.parking.application.port.OutcomeOperationalizationObserverPort;
import java.time.Clock;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Evaluates pending outcome triggers, oldest first, each in a transaction of its own. A trigger
 * that fails (an evaluation failure, a type this build cannot read, or a database error) is
 * counted on its row in another transaction and dead-lettered after
 * {@code parkio.parking.outcome.max-processing-attempts}; the rest of the batch goes on. A run
 * goes on while a batch comes back full, for at most {@code max-run}. Two instances may read the
 * same ids: a trigger is handled only by the transaction that locks it while it is still pending.
 */
@Component
@ConditionalOnProperty(
        name = "parkio.lifecycle.outcome-validation.enabled",
        havingValue = "true",
        matchIfMissing = true)
public class OutcomeValidationTriggerJob {

    /** {@code last_failure_stage} of a trigger whose type this build cannot read. */
    public static final String UNREADABLE_TRIGGER = "UNREADABLE_TRIGGER";

    /** {@code last_failure_stage} of a trigger whose transaction failed in the database. */
    public static final String PERSISTENCE_FAILURE = "PERSISTENCE_FAILURE";

    private static final Logger log = LoggerFactory.getLogger(OutcomeValidationTriggerJob.class);

    private final OutcomeEvaluationTriggerPort triggers;
    private final OutcomeValidationApplicationService service;
    private final OutcomeOperationalizationObserverPort observer;
    private final Clock clock;
    private final int batchSize;
    private final Duration maxRun;
    private final TransactionTemplate transactions;

    public OutcomeValidationTriggerJob(
            OutcomeEvaluationTriggerPort triggers,
            OutcomeValidationApplicationService service,
            OutcomeOperationalizationObserverPort observer,
            Clock clock,
            PlatformTransactionManager transactionManager,
            @Value("${parkio.lifecycle.outcome-validation.batch-size:100}") int batchSize,
            @Value("${parkio.lifecycle.outcome-validation.max-run:PT30S}") Duration maxRun) {
        this.triggers = triggers;
        this.service = service;
        this.observer = observer;
        this.clock = clock;
        this.batchSize = batchSize;
        this.maxRun = maxRun;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.outcome-validation.fixed-delay-ms:60000}")
    public void processPendingTriggers() {
        try {
            long started = System.nanoTime();
            Set<UUID> notCompleted = new HashSet<>();
            List<UUID> batch;
            int completed;
            do {
                batch = nextBatch(notCompleted);
                observer.recordSchedulerCandidates(batch.size());
                completed = 0;
                for (UUID triggerId : batch) {
                    if (processOne(triggerId)) {
                        completed++;
                    } else {
                        notCompleted.add(triggerId);
                    }
                }
                observer.recordSchedulerCompleted(completed);
                // A batch in which nothing succeeds ends the run: a fault that hits every trigger
                // must not take an attempt from all that wait.
            } while (batch.size() == batchSize && completed > 0 && System.nanoTime() - started < maxRun.toNanos());
        } catch (RuntimeException ex) {
            observer.recordSchedulerFailed();
            log.error("Outcome trigger scheduler tick failed", ex);
        }
    }

    /** The oldest pending triggers this run has not tried yet: a trigger gets one attempt per run. */
    private List<UUID> nextBatch(Set<UUID> tried) {
        List<UUID> pending = transactions.execute(
                status -> triggers.findPendingTriggerIds(batchSize + tried.size()));
        return pending.stream().filter(id -> !tried.contains(id)).limit(batchSize).toList();
    }

    /** True when the trigger was processed; false when it failed or was not this run's to handle. */
    private boolean processOne(UUID triggerId) {
        Optional<String> failureStage;
        try {
            failureStage = transactions.execute(status -> {
                Optional<LockedTrigger> locked = triggers.lockPending(triggerId);
                if (locked.isEmpty()) {
                    return null;
                }
                if (locked.get().request().isEmpty()) {
                    return Optional.of(UNREADABLE_TRIGGER);
                }
                OutcomeProcessingResult result = service.process(locked.get().request().get());
                if (result.status() == OutcomeProcessingResult.Status.FAILED) {
                    status.setRollbackOnly();
                    return Optional.of(result.failureStage().map(Enum::name).orElse("UNKNOWN"));
                }
                triggers.markProcessed(triggerId, clock.instant());
                return Optional.<String>empty();
            });
        } catch (RuntimeException ex) {
            // A database error aborts the whole transaction; nothing of it was kept.
            log.warn("Outcome trigger failed in the database, triggerId={}: {}", triggerId, ex.getClass().getSimpleName());
            failureStage = Optional.of(PERSISTENCE_FAILURE);
        }
        if (failureStage == null) {
            return false;
        }
        if (failureStage.isEmpty()) {
            return true;
        }
        recordFailure(triggerId, failureStage.get());
        return false;
    }

    private void recordFailure(UUID triggerId, String stage) {
        try {
            Boolean deadLettered = transactions.execute(
                    status -> triggers.recordFailure(triggerId, stage, clock.instant()));
            if (Boolean.TRUE.equals(deadLettered)) {
                log.warn("Outcome trigger dead-lettered, triggerId={} stage={}", triggerId, stage);
                observer.recordTriggerDeadLettered(stage);
            }
        } catch (RuntimeException ex) {
            log.warn("Outcome trigger failure could not be recorded, triggerId={}: {}",
                    triggerId, ex.getClass().getSimpleName());
        }
    }
}