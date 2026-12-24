package com.parkio.user.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.user.infrastructure.persistence.jpa.InboxEventJpaRepository;
import com.parkio.user.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.WeakReference;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * Verifies the outbox/inbox backlog gauges read repository counts lazily and convert
 * the oldest unpublished row into an age in seconds.
 */
class MessagingMetricsTest {

    private static final Instant NOW = Instant.parse("2026-06-09T12:00:00Z");
    private static final Duration REFRESH = Duration.ofMinutes(1);

    private final OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
    private final InboxEventJpaRepository inbox = mock(InboxEventJpaRepository.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

    // Micrometer gauges hold their state object weakly. The service's Spring context keeps the
    // metrics bean alive; a test that discards the instance lets the collector take it before the
    // gauges are read, and they then report NaN. Keep it here for the whole test.
    private MessagingMetrics metrics;

    @Test
    void gaugesReflectRepositoryCounts() {
        when(outbox.countByPublishedFalseAndDeadLetteredFalse()).thenReturn(4L);
        when(outbox.countByDeadLetteredTrue()).thenReturn(2L);
        when(outbox.findOldestUnpublishedCreatedAt()).thenReturn(NOW.minusSeconds(90));
        when(inbox.count()).thenReturn(12L);

        metrics = new MessagingMetrics(outbox, inbox, clock, registry, REFRESH);
        collectGarbage();

        assertThat(registry.get("parkio.outbox.unpublished.count").gauge().value()).isEqualTo(4.0);
        assertThat(registry.get("parkio.outbox.deadlettered.count").gauge().value()).isEqualTo(2.0);
        assertThat(registry.get("parkio.outbox.oldest.unpublished.age.seconds").gauge().value()).isEqualTo(90.0);
        assertThat(registry.get("parkio.inbox.processed.count").gauge().value()).isEqualTo(12.0);
    }

    @Test
    void emptyBacklogReportsZeroAge() {
        when(outbox.countByPublishedFalseAndDeadLetteredFalse()).thenReturn(0L);
        when(outbox.countByDeadLetteredTrue()).thenReturn(0L);
        when(outbox.findOldestUnpublishedCreatedAt()).thenReturn(null);

        metrics = new MessagingMetrics(outbox, inbox, clock, registry, REFRESH);
        collectGarbage();

        assertThat(registry.get("parkio.outbox.unpublished.count").gauge().value()).isZero();
        assertThat(registry.get("parkio.outbox.deadlettered.count").gauge().value()).isZero();
        assertThat(registry.get("parkio.outbox.oldest.unpublished.age.seconds").gauge().value()).isZero();
    }

    @Test
    void theInboxCountIsReusedUntilTheRefreshIntervalHasPassed() {
        MutableClock time = new MutableClock(NOW);
        when(inbox.count()).thenReturn(12L, 15L);

        metrics = new MessagingMetrics(outbox, inbox, time, registry, REFRESH);
        double first = registry.get("parkio.inbox.processed.count").gauge().value();
        time.now = NOW.plusSeconds(59);
        double cached = registry.get("parkio.inbox.processed.count").gauge().value();
        time.now = NOW.plusSeconds(60);
        double refreshed = registry.get("parkio.inbox.processed.count").gauge().value();

        assertThat(first).isEqualTo(12.0);
        assertThat(cached).isEqualTo(12.0);
        assertThat(refreshed).isEqualTo(15.0);
        verify(inbox, times(2)).count();
    }

    /**
     * DB-5: so are the counts of acknowledged dead letters and of the recovery actions, which no alert needs within the
     * minute. Prometheus asks every 15 seconds.
     */
    @Test
    void theCountsOfAcknowledgedAndRecoveredDeadLettersAreReadOnceAMinute() {
        MutableClock time = new MutableClock(NOW);
        when(outbox.countAcknowledgedDeadletters()).thenReturn(3L, 4L);
        when(outbox.countRecoveryAuditByAction("RETRY")).thenReturn(2L);
        when(outbox.countRecoveryAuditByAction("ACKNOWLEDGE")).thenReturn(1L);
        when(outbox.countByDeadLetteredTrue()).thenReturn(5L);
        metrics = new MessagingMetrics(outbox, inbox, time, registry, REFRESH);

        for (int scrape = 0; scrape < 4; scrape++) {
            time.now = NOW.plusSeconds(15L * scrape);
            assertThat(gauge("parkio.outbox.deadlettered.acknowledged.count")).isEqualTo(3.0);
            assertThat(gauge("parkio.outbox.recovery.retry.count")).isEqualTo(2.0);
            assertThat(gauge("parkio.outbox.recovery.acknowledged.count")).isEqualTo(1.0);
            assertThat(gauge("parkio.outbox.deadlettered.count")).isEqualTo(5.0);
        }

        verify(outbox, times(4)).countByDeadLetteredTrue();
        verify(outbox, times(1)).countAcknowledgedDeadletters();
        verify(outbox, times(1)).countRecoveryAuditByAction("RETRY");
        verify(outbox, times(1)).countRecoveryAuditByAction("ACKNOWLEDGE");

        time.now = NOW.plusSeconds(60);
        assertThat(gauge("parkio.outbox.deadlettered.acknowledged.count")).as("a minute after the first read")
                .isEqualTo(4.0);
    }

    /** A count that failed is not kept for the minute: that scrape reports none, and the next one asks again. */
    @Test
    void aFailedCountIsAskedForAgainByTheNextScrape() {
        when(inbox.count()).thenThrow(new IllegalStateException("synthetic")).thenReturn(40L);
        metrics = new MessagingMetrics(outbox, inbox, clock, registry, REFRESH);

        assertThat(gauge("parkio.inbox.processed.count")).isNaN();
        assertThat(gauge("parkio.inbox.processed.count")).isEqualTo(40.0);
    }

    private double gauge(String name) {
        return registry.get(name).gauge().value();
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        @Override
        public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    /**
     * Runs the collector until a fresh, weakly reachable object is gone. A gauge whose state object
     * were only weakly reachable would read NaN after this.
     */
    private static void collectGarbage() {
        WeakReference<Object> canary = new WeakReference<>(new Object());
        for (int attempt = 0; attempt < 50 && canary.get() != null; attempt++) {
            System.gc();
        }
        assertThat(canary.get()).as("a garbage collection ran").isNull();
    }
}
