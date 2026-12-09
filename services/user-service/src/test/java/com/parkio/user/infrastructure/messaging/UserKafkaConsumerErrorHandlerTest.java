package com.parkio.user.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.core.JsonParseException;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import java.util.ArrayList;
import java.util.List;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.kafka.listener.ListenerExecutionFailedException;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.BackOffExecution;

/**
 * The consumers' error handler: a database that is away for a short while must not send events to the
 * dead-letter topic, while a message that can never be processed goes there at once.
 */
class UserKafkaConsumerErrorHandlerTest {

    private final List<ConsumerRecord<?, ?>> deadLettered = new ArrayList<>();
    private final DefaultErrorHandler handler =
            UserKafkaConsumerConfig.errorHandler((record, ex) -> deadLettered.add(record));
    private final Consumer<?, ?> consumer = mock(Consumer.class);
    private final MessageListenerContainer container = mock(MessageListenerContainer.class);
    private final ConsumerRecord<String, String> record =
            new ConsumerRecord<>("parkio.auth.user", 0, 42L, "key", "{}");

    @Test
    void retriesADatabaseOutageForAboutFiveMinutesWithPausesOfAtMostHalfAMinute() {
        for (Exception failure : List.<Exception>of(
                new CannotCreateTransactionException("Could not open JPA EntityManager for transaction"),
                new QueryTimeoutException("timeout"),
                new DataAccessResourceFailureException("connection refused"),
                new UserException(UserErrorCode.PROFILE_BUSY))) {
            BackOff backOff = UserKafkaConsumerConfig.backOffFor(listenerFailure(failure));
            assertThat(backOff).as(failure.getClass().getSimpleName()).isNotNull();
            assertThat(totalMillis(backOff)).isBetween(270_000L, 330_000L);
            assertThat(longestPauseMillis(backOff)).isLessThanOrEqualTo(30_000L);
        }
    }

    @Test
    void retriesAnyOtherFailureForAboutAMinute() {
        assertThat(UserKafkaConsumerConfig.backOffFor(listenerFailure(new IllegalStateException("bug")))).isNull();
        assertThat(totalMillis(UserKafkaConsumerConfig.retryBackOff())).isBetween(45_000L, 90_000L);
    }

    @Test
    void doesNotDeadLetterATransientDatabaseFailureOnItsFirstDeliveries() {
        when(container.isRunning()).thenReturn(false);

        for (int delivery = 0; delivery < 4; delivery++) {
            boolean recovered = handler.handleOne(listenerFailure(new CannotCreateTransactionException(
                    "Could not open JPA EntityManager for transaction")), record, consumer, container);
            assertThat(recovered).isFalse();
        }
        assertThat(handler.handleOne(listenerFailure(new QueryTimeoutException("timeout")), record, consumer,
                container)).isFalse();
        assertThat(handler.handleOne(listenerFailure(new UserException(UserErrorCode.PROFILE_BUSY)), record,
                consumer, container)).isFalse();
        assertThat(deadLettered).isEmpty();
    }

    @Test
    void deadLettersATransientFailureOnceTheRetryBudgetIsSpent() {
        when(container.isRunning()).thenReturn(false);
        int retries = countRetries(UserKafkaConsumerConfig.transientRetryBackOff());

        for (int delivery = 0; delivery < retries; delivery++) {
            assertThat(handler.handleOne(listenerFailure(new CannotCreateTransactionException("db down")), record,
                    consumer, container)).isFalse();
        }
        assertThat(handler.handleOne(listenerFailure(new CannotCreateTransactionException("db down")), record,
                consumer, container)).isTrue();
        assertThat(deadLettered).containsExactly(record);
    }

    @Test
    void deadLettersAnUnreadableMessageOnItsFirstDelivery() {
        boolean recovered = handler.handleOne(listenerFailure(new JsonParseException(null, "not JSON")), record,
                consumer, container);

        assertThat(recovered).isTrue();
        assertThat(deadLettered).containsExactly(record);
    }

    @Test
    void deadLettersAnInvalidPayloadOnItsFirstDelivery() {
        boolean recovered = handler.handleOne(listenerFailure(new IllegalArgumentException("bad value")), record,
                consumer, container);

        assertThat(recovered).isTrue();
        assertThat(deadLettered).containsExactly(record);
    }

    private static long totalMillis(BackOff backOff) {
        long total = 0;
        BackOffExecution execution = backOff.start();
        for (long next = execution.nextBackOff(); next != BackOffExecution.STOP; next = execution.nextBackOff()) {
            total += next;
        }
        return total;
    }

    private static long longestPauseMillis(BackOff backOff) {
        long longest = 0;
        BackOffExecution execution = backOff.start();
        for (long next = execution.nextBackOff(); next != BackOffExecution.STOP; next = execution.nextBackOff()) {
            longest = Math.max(longest, next);
        }
        return longest;
    }

    private static int countRetries(BackOff backOff) {
        BackOffExecution execution = backOff.start();
        int retries = 0;
        while (execution.nextBackOff() != BackOffExecution.STOP) {
            retries++;
        }
        return retries;
    }

    private static ListenerExecutionFailedException listenerFailure(Throwable cause) {
        return new ListenerExecutionFailedException("Listener failed", cause);
    }
}
