package com.parkio.auth.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.util.backoff.BackOffExecution;

class AuthKafkaConsumerRetryTest {

    /** A database restart or a full pool lasts seconds; a live status event must outlast it, not be dead-lettered. */
    @Test
    void aFailingRecordIsRetriedForMinutesWithEachPauseFarBelowThePollInterval() {
        BackOffExecution execution = AuthKafkaConsumerConfig.retryBackOff().start();
        long total = 0;
        int retries = 0;
        for (long next = execution.nextBackOff(); next != BackOffExecution.STOP; next = execution.nextBackOff()) {
            assertThat(next).isLessThanOrEqualTo(Duration.ofSeconds(30).toMillis());
            total += next;
            retries++;
        }

        assertThat(retries).isEqualTo(8);
        assertThat(Duration.ofMillis(total)).isBetween(Duration.ofMinutes(1), Duration.ofMinutes(4));
    }
}
