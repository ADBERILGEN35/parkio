package com.parkio.moderation.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.core.JsonParseException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.kafka.listener.ListenerExecutionFailedException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.BackOffExecution;

class ConsumerErrorHandlingTest {

    @Test
    void anUnreachableDatabaseIsRetriedForAboutFiveMinutesBeforeTheDeadLetterTopic() {
        BackOff backOff = ConsumerErrorHandling.backOffFor(new ListenerExecutionFailedException("listener failed",
                new CannotCreateTransactionException("Could not open JPA EntityManager for transaction")));

        List<Long> pauses = pauses(backOff);

        assertThat(pauses).hasSizeGreaterThanOrEqualTo(10);
        assertThat(pauses.stream().mapToLong(Long::longValue).sum()).isBetween(270_000L, 330_000L);
        // Each pause stays far below max.poll.interval.ms (300 s), so the consumer keeps its partitions.
        assertThat(pauses).allSatisfy(pause -> assertThat(pause).isLessThanOrEqualTo(30_000L));
    }

    @Test
    void lockConflictsAreTransientToo() {
        assertThat(ConsumerErrorHandling.isTransient(new ListenerExecutionFailedException("listener failed",
                new ObjectOptimisticLockingFailureException("ModerationCaseEntity", "id")))).isTrue();
        assertThat(ConsumerErrorHandling.isTransient(new CannotAcquireLockException("lock timeout"))).isTrue();
    }

    @Test
    void poisonRecordsKeepTheShortDefaultBudget() {
        assertThat(ConsumerErrorHandling.backOffFor(new ListenerExecutionFailedException("listener failed",
                new JsonParseException(null, "Unexpected character")))).isNull();
        assertThat(ConsumerErrorHandling.backOffFor(new ListenerExecutionFailedException("listener failed",
                new DataIntegrityViolationException("duplicate key")))).isNull();
        assertThat(ConsumerErrorHandling.backOffFor(new IllegalArgumentException("Not a spot end: ParkingSpotCreated"))).isNull();
    }

    private static List<Long> pauses(BackOff backOff) {
        BackOffExecution execution = backOff.start();
        List<Long> pauses = new ArrayList<>();
        for (long next = execution.nextBackOff(); next != BackOffExecution.STOP; next = execution.nextBackOff()) {
            pauses.add(next);
        }
        return pauses;
    }
}
