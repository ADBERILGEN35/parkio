package com.parkio.notification.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

/**
 * Review of #987: the {@code ..._dry_run_candidates} gauge shows what the last count found only while runs count. A run
 * that removes sets it to 0, so it never keeps showing a count from a mode no longer in force.
 */
class BatchedRetentionJobTest {

    private static final String GAUGE = "parkio.notification.test_retention.dry_run_candidates";

    private static final PlatformTransactionManager NO_TRANSACTIONS = new PlatformTransactionManager() {
        @Override
        public TransactionStatus getTransaction(TransactionDefinition definition) {
            return new SimpleTransactionStatus();
        }

        @Override
        public void commit(TransactionStatus status) {
        }

        @Override
        public void rollback(TransactionStatus status) {
        }
    };

    @Test
    void aRunThatRemovesSetsTheDryRunGaugeToZero() {
        SimpleMeterRegistry meters = new SimpleMeterRegistry();
        SevenCandidates job = new SevenCandidates(meters);

        job.floor = Duration.ofDays(400);
        assertThat(job.runIfEnabled()).as("below the floor: counted, nothing removed").isEqualTo(7);
        assertThat(meters.get(GAUGE).gauge().value()).isEqualTo(7.0);

        job.floor = Duration.ZERO;
        assertThat(job.runIfEnabled()).as("removed").isEqualTo(3);
        assertThat(meters.get(GAUGE).gauge().value()).isZero();
        assertThat(job.lastDryRunCandidates()).isZero();
    }

    /** Seven rows past a 30-day retention; a removing run takes three. The floor can move, as no real job's can. */
    private static final class SevenCandidates extends BatchedRetentionJob {

        private Duration floor = Duration.ZERO;

        SevenCandidates(MeterRegistry meters) {
            super(GAUGE, "test rows", NO_TRANSACTIONS, Clock.systemUTC(), meters,
                    new RetentionSettings(true, false, Duration.ofDays(30), 10), 1);
        }

        @Override
        protected Duration retentionFloor() {
            return floor;
        }

        @Override
        protected long countCandidates(Instant now) {
            return 7;
        }

        @Override
        protected int purgeBatch(Instant now, int limit) {
            return 3;
        }
    }
}
