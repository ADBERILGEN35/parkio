package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.fraud.FraudPolicyConfig;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * How long outcomes are kept ({@code parkio.lifecycle.outcome-history-retention.retention}). The shadow jobs
 * claim only outcomes inside it, whether or not the clean-up runs: a claim then reads one period of outcomes
 * and not the whole table, and an outcome whose ledger rows are due for deletion is never evaluated again.
 */
@Component
public class OutcomeHistoryPeriod {

    /** A fraud evaluation reads the reporter's outcomes of this window. */
    static final Duration MIN_RETENTION = FraudPolicyConfig.ROLLING_WINDOW;

    private final Duration retention;
    private final Clock clock;

    public OutcomeHistoryPeriod(
            @Value("${parkio.lifecycle.outcome-history-retention.retention:P365D}") Duration retention, Clock clock) {
        if (retention == null || retention.compareTo(MIN_RETENTION) < 0) {
            throw new IllegalArgumentException(
                    "parkio.lifecycle.outcome-history-retention.retention must be at least " + MIN_RETENTION);
        }
        this.retention = retention;
        this.clock = clock;
    }

    public Duration retention() {
        return retention;
    }

    /** The evaluation time of the oldest outcome the shadow jobs still take. */
    public Instant start() {
        return clock.instant().minus(retention);
    }
}
