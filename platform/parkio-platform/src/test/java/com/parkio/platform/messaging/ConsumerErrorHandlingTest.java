package com.parkio.platform.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.core.JsonParseException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.kafka.listener.ListenerExecutionFailedException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.BackOffExecution;

class ConsumerErrorHandlingTest {

    @Test
    void anUnreachableDatabaseIsRetriedForAboutFiveMinutesBeforeTheDeadLetterTopic() {
        for (Exception failure : List.<Exception>of(
                new CannotCreateTransactionException("Could not open JPA EntityManager for transaction"),
                new DataAccessResourceFailureException("connection refused"))) {
            List<Long> pauses = pauses(ConsumerErrorHandling.backOffFor(listenerFailure(failure)));

            assertThat(pauses).startsWith(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L);
            assertThat(pauses.stream().mapToLong(Long::longValue).sum()).isBetween(270_000L, 330_000L);
            assertThat(pauses).allSatisfy(pause -> assertThat(pause)
                    .isLessThanOrEqualTo(ConsumerErrorHandling.TRANSIENT_MAX_INTERVAL_MS));
        }
    }

    @Test
    void lockConflictsAreTransientToo() {
        assertThat(ConsumerErrorHandling.isTransient(
                listenerFailure(new OptimisticLockingFailureException("row was updated")))).isTrue();
        assertThat(ConsumerErrorHandling.isTransient(new CannotAcquireLockException("lock timeout"))).isTrue();
    }

    @Test
    void poisonRecordsKeepTheShortDefaultBudget() {
        assertThat(ConsumerErrorHandling.backOffFor(
                listenerFailure(new JsonParseException(null, "Unexpected character")))).isNull();
        assertThat(ConsumerErrorHandling.backOffFor(
                listenerFailure(new DataIntegrityViolationException("duplicate key")))).isNull();
        assertThat(ConsumerErrorHandling.backOffFor(new IllegalArgumentException("Not a spot end"))).isNull();
    }

    private static ListenerExecutionFailedException listenerFailure(Exception cause) {
        return new ListenerExecutionFailedException("listener failed", cause);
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
