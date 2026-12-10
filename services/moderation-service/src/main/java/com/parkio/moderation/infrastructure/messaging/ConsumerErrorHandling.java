package com.parkio.moderation.infrastructure.messaging;

import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.kafka.listener.ConsumerRecordRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.ExponentialBackOff;
import org.springframework.util.backoff.FixedBackOff;

/**
 * Retry policy before a record goes to {@code parkio.dlt.moderation}, as gamification-service has it. A
 * database that is briefly unreachable (restart, fail-over, a short maintenance window) or a lock conflict gets
 * about five minutes of retries with a growing pause of at most 30 s, well inside the consumer's poll interval
 * (300 s), so the events in flight are applied once it is back instead of all being dead-lettered: a dead-lettered
 * {@code ParkingSpotReviewFailed} leaves a case open, a dead-lettered {@code ParkingSpotCreated} leaves a spot
 * without its owner row. Every other failure, a poison record included, keeps the short budget of three attempts.
 */
final class ConsumerErrorHandling {

    static final long TRANSIENT_INITIAL_INTERVAL_MS = 1_000L;
    static final long TRANSIENT_MAX_INTERVAL_MS = 30_000L;
    static final long TRANSIENT_MAX_ELAPSED_MS = 300_000L;

    private static final BackOff DEFAULT_BACK_OFF = new FixedBackOff(500L, 2L);
    private static final BackOff TRANSIENT_BACK_OFF = transientBackOff();

    private ConsumerErrorHandling() {
    }

    static DefaultErrorHandler errorHandler(ConsumerRecordRecoverer recoverer) {
        DefaultErrorHandler handler = new DefaultErrorHandler(recoverer, DEFAULT_BACK_OFF);
        handler.setBackOffFunction((record, ex) -> backOffFor(ex));
        // A transient failure on one record and a poison failure on the next must not share a count.
        handler.setResetStateOnExceptionChange(true);
        return handler;
    }

    /** The back-off for this failure, or {@code null} for the handler's default. */
    static BackOff backOffFor(Exception failure) {
        return isTransient(failure) ? TRANSIENT_BACK_OFF : null;
    }

    static boolean isTransient(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof TransientDataAccessException
                    || cause instanceof DataAccessResourceFailureException
                    || cause instanceof CannotCreateTransactionException) {
                return true;
            }
            if (cause.getCause() == cause) {
                break;
            }
        }
        return false;
    }

    private static BackOff transientBackOff() {
        ExponentialBackOff backOff = new ExponentialBackOff(TRANSIENT_INITIAL_INTERVAL_MS, 2.0);
        backOff.setMaxInterval(TRANSIENT_MAX_INTERVAL_MS);
        backOff.setMaxElapsedTime(TRANSIENT_MAX_ELAPSED_MS);
        return backOff;
    }
}
