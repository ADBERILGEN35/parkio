package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.OutcomeValidationApplicationService;
import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import com.parkio.parking.application.outcome.OutcomeProcessingFailureStage;
import com.parkio.parking.application.outcome.OutcomeProcessingResult;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.application.port.OutcomeOperationalizationObserverPort;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

class OutcomeValidationTriggerJobTest {

    private static final int BATCH = 100;
    private static final Duration MAX_RUN = Duration.ofMinutes(10);

    private final Queue triggers = new Queue();

    @Test
    void oneRunEvaluatesEveryTriggerThatWaits() {
        triggers.add(250);

        run(MAX_RUN);

        assertThat(triggers.pending).as("triggers still waiting after one run").isEmpty();
        assertThat(triggers.failed).isEmpty();
    }

    /** Ten attempts are ten runs, not ten batches: a fault that lasts a minute dead-letters nothing. */
    @Test
    void aTriggerThatFailsGetsOneAttemptPerRunAndDoesNotHoldUpTheOthers() {
        List<UUID> failing = triggers.addFailing(3);
        triggers.add(250);

        run(MAX_RUN);

        assertThat(triggers.pending).as("triggers still waiting after one run").isEqualTo(failing);
        assertThat(triggers.failed).as("attempts taken").isEqualTo(failing);

        run(MAX_RUN);

        assertThat(triggers.failed).as("attempts taken by two runs")
                .isEqualTo(Stream.concat(failing.stream(), failing.stream()).toList());
    }

    /** Given up, it no longer waits: the next read finds more new triggers than a batch takes. */
    @Test
    void aTriggerThatIsGivenUpDoesNotEndTheRun() {
        triggers.givesUpAfterOneAttempt = true;
        triggers.addFailing(3);
        triggers.add(250);

        run(MAX_RUN);

        assertThat(triggers.pending).as("triggers still waiting after one run").isEmpty();
    }

    @Test
    void aBatchInWhichNothingSucceedsEndsTheRun() {
        triggers.addFailing(250);

        run(MAX_RUN);

        assertThat(triggers.failed).as("attempts taken").hasSize(BATCH);
    }

    /** The job shares its threads with others: past the limit the rest waits for the next run. */
    @Test
    void aRunEndsAtItsTimeLimit() {
        triggers.add(250);

        run(Duration.ZERO);

        assertThat(triggers.pending).as("triggers still waiting after one run").hasSize(150);
    }

    @Test
    void aBatchThatIsNotFullIsTheLastOne() {
        triggers.add(30);

        run(MAX_RUN);

        assertThat(triggers.pending).isEmpty();
        assertThat(triggers.reads).isEqualTo(1);
    }

    private void run(Duration maxRun) {
        OutcomeValidationApplicationService service = mock(OutcomeValidationApplicationService.class);
        when(service.process(any())).thenAnswer(call -> {
            OutcomeEvaluationTriggerRequest request = call.getArgument(0);
            return triggers.failing.contains(request.evaluationId())
                    ? OutcomeProcessingResult.failed(
                            request.evaluationId(), request.triggerType(), OutcomeProcessingFailureStage.EVALUATION_FAILURE)
                    : OutcomeProcessingResult.appended(request.evaluationId(), request.triggerType());
        });
        PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
        when(transactions.getTransaction(any())).thenAnswer(call -> new SimpleTransactionStatus());
        new OutcomeValidationTriggerJob(triggers, service, OutcomeOperationalizationObserverPort.noop(),
                Clock.systemUTC(), transactions, BATCH, maxRun).processPendingTriggers();
    }

    /** The pending triggers, oldest first; a trigger's id is its evaluation's here. */
    private static final class Queue implements OutcomeEvaluationTriggerPort {
        private final List<UUID> pending = new ArrayList<>();
        private final Set<UUID> failing = new HashSet<>();
        private final List<UUID> failed = new ArrayList<>();
        private boolean givesUpAfterOneAttempt;
        private int reads;

        void add(int count) {
            Stream.generate(UUID::randomUUID).limit(count).forEach(pending::add);
        }

        List<UUID> addFailing(int count) {
            List<UUID> added = Stream.generate(UUID::randomUUID).limit(count).toList();
            pending.addAll(added);
            failing.addAll(added);
            return added;
        }

        @Override
        public void enqueue(OutcomeEvaluationTriggerRequest trigger) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void withdrawClaim(UUID parkingSpotId, UUID triggerReference, Instant withdrawnAt) {
            throw new UnsupportedOperationException();
        }

        @Override
        public List<UUID> findPendingTriggerIds(int limit) {
            reads++;
            return List.copyOf(pending.subList(0, Math.min(limit, pending.size())));
        }

        @Override
        public Optional<LockedTrigger> lockPending(UUID triggerId) {
            return Optional.of(new LockedTrigger(triggerId, Optional.of(new OutcomeEvaluationTriggerRequest(
                    triggerId, UUID.randomUUID(), OutcomeEvaluationTrigger.CLAIM, UUID.randomUUID(),
                    Instant.EPOCH, Instant.EPOCH))));
        }

        @Override
        public void markProcessed(UUID triggerId, Instant processedAt) {
            pending.remove(triggerId);
        }

        @Override
        public boolean recordFailure(UUID triggerId, String failureStage, Instant failedAt) {
            failed.add(triggerId);
            return givesUpAfterOneAttempt && pending.remove(triggerId);
        }
    }
}
