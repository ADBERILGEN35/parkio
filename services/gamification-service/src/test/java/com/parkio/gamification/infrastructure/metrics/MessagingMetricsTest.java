package com.parkio.gamification.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.gamification.infrastructure.persistence.jpa.InboxEventJpaRepository;
import com.parkio.gamification.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * Prometheus reads every gauge each 15 seconds. The counts that no alert needs within the minute are read from
 * the database once a minute, the backlog gauges the outbox alerts read on every scrape.
 */
class MessagingMetricsTest {

    private static final Instant NOW = Instant.parse("2026-12-24T12:00:00Z");
    private static final Duration SCRAPE_INTERVAL = Duration.ofSeconds(15);

    private final OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
    private final InboxEventJpaRepository inbox = mock(InboxEventJpaRepository.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final MutableClock clock = new MutableClock(NOW);

    // Micrometer holds the state object of a gauge weakly: without this field the gauges could read NaN.
    private MessagingMetrics metrics;

    @Test
    void theSlowCountsAreReadOncePerMinuteAndTheBacklogOnEveryScrape() {
        when(inbox.count()).thenReturn(40L);
        when(outbox.countAcknowledgedDeadletters()).thenReturn(3L);
        when(outbox.countRecoveryAuditByAction("RETRY")).thenReturn(2L);
        when(outbox.countRecoveryAuditByAction("ACKNOWLEDGE")).thenReturn(1L);
        when(outbox.countByPublishedFalseAndDeadLetteredFalse()).thenReturn(5L);
        when(outbox.countByDeadLetteredTrue()).thenReturn(4L);
        when(outbox.findOldestUnpublishedCreatedAt()).thenReturn(NOW.minusSeconds(30));
        when(outbox.findOldestOpenDeadletterCreatedAt()).thenReturn(NOW.minusSeconds(7200));
        metrics = new MessagingMetrics(outbox, inbox, clock, registry);

        for (int scrape = 0; scrape < 4; scrape++) {
            assertThat(gauge("parkio.inbox.processed.count")).isEqualTo(40.0);
            assertThat(gauge("parkio.outbox.deadlettered.acknowledged.count")).isEqualTo(3.0);
            assertThat(gauge("parkio.outbox.recovery.retry.count")).isEqualTo(2.0);
            assertThat(gauge("parkio.outbox.recovery.acknowledged.count")).isEqualTo(1.0);
            assertThat(gauge("parkio.outbox.unpublished.count")).isEqualTo(5.0);
            assertThat(gauge("parkio.outbox.deadlettered.count")).isEqualTo(4.0);
            assertThat(gauge("parkio.outbox.oldest.unpublished.age.seconds")).isEqualTo(30.0 + 15 * scrape);
            assertThat(gauge("parkio.outbox.deadlettered.oldest.age.seconds")).isEqualTo(7200.0 + 15 * scrape);
            clock.advance(SCRAPE_INTERVAL);
        }

        verify(outbox, times(4)).countByPublishedFalseAndDeadLetteredFalse();
        verify(outbox, times(4)).countByDeadLetteredTrue();
        verify(outbox, times(4)).findOldestUnpublishedCreatedAt();
        verify(outbox, times(4)).findOldestOpenDeadletterCreatedAt();
        verify(inbox, times(1)).count();
        verify(outbox, times(1)).countAcknowledgedDeadletters();
        verify(outbox, times(1)).countRecoveryAuditByAction("RETRY");
        verify(outbox, times(1)).countRecoveryAuditByAction("ACKNOWLEDGE");

        // A minute after the first read the next scrape reads again.
        when(inbox.count()).thenReturn(41L);
        assertThat(gauge("parkio.inbox.processed.count")).isEqualTo(41.0);
    }

    private double gauge(String name) {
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
