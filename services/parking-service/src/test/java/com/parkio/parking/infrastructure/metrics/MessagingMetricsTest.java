package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The inbox, acknowledged dead-letter and recovery-audit counts are read at most once a minute; the
 * backlog gauges the outbox alerts read stay live on every scrape.
 */
class MessagingMetricsTest {

    private static final Instant NOW = Instant.parse("2026-12-11T12:00:00Z");

    @Test
    void theSlowCountsAreReadOncePerMinuteAndTheBacklogOnEveryScrape() {
        OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
        AtomicInteger inboxReads = new AtomicInteger();
        JdbcTemplate jdbc = new JdbcTemplate() {
            @Override
            @SuppressWarnings("unchecked")
            public <T> T queryForObject(String sql, Class<T> requiredType) {
                inboxReads.incrementAndGet();
                return (T) Long.valueOf(40L);
            }
        };
        when(outbox.countAcknowledgedDeadletters()).thenReturn(3L);
        when(outbox.countRecoveryAuditByAction("RETRY")).thenReturn(2L);
        when(outbox.countRecoveryAuditByAction("ACKNOWLEDGE")).thenReturn(1L);
        when(outbox.countByPublishedFalseAndDeadLetteredFalse()).thenReturn(5L);
        MutableClock clock = new MutableClock(NOW);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        MessagingMetrics metrics = new MessagingMetrics(outbox, jdbc, clock, registry);

        for (int scrape = 0; scrape < 4; scrape++) {
            assertThat(gauge(registry, "parkio.inbox.processed.count")).isEqualTo(40.0);
            assertThat(gauge(registry, "parkio.outbox.deadlettered.acknowledged.count")).isEqualTo(3.0);
            assertThat(gauge(registry, "parkio.outbox.recovery.retry.count")).isEqualTo(2.0);
            assertThat(gauge(registry, "parkio.outbox.recovery.acknowledged.count")).isEqualTo(1.0);
            assertThat(gauge(registry, "parkio.outbox.unpublished.count")).isEqualTo(5.0);
            clock.advance(Duration.ofSeconds(14));
        }
        assertThat(inboxReads).hasValue(1);
        verify(outbox, times(1)).countAcknowledgedDeadletters();
        verify(outbox, times(1)).countRecoveryAuditByAction("RETRY");
        verify(outbox, times(1)).countRecoveryAuditByAction("ACKNOWLEDGE");
        verify(outbox, times(4)).countByPublishedFalseAndDeadLetteredFalse();

        clock.advance(Duration.ofSeconds(4));
        gauge(registry, "parkio.inbox.processed.count");
        assertThat(inboxReads).hasValue(2);
        assertThat(metrics).isNotNull();
    }

    private static double gauge(SimpleMeterRegistry registry, String name) {
        return registry.get(name).gauge().value();
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
