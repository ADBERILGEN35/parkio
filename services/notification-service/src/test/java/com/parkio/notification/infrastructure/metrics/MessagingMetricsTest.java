package com.parkio.notification.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.notification.infrastructure.persistence.jpa.InboxEventJpaRepository;
import com.parkio.notification.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.WeakReference;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The outbox now carries erasure ACKs (U05), so its dead-letter gauges must exist here too:
 * without them {@code OutboxDeadlettered} could never fire for this service (B11).
 */
class MessagingMetricsTest {

    private static final Instant NOW = Instant.parse("2026-10-03T12:00:00Z");

    private final OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
    private final InboxEventJpaRepository inbox = mock(InboxEventJpaRepository.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

    // Micrometer gauges hold their state object weakly. The service's Spring context keeps the
    // metrics bean alive; a test that discards the instance lets the collector take it before the
    // gauges are read, and they then report NaN. Keep it here for the whole test.
    private MessagingMetrics metrics;

    @Test
    void deadLetterGaugesReflectTheRepository() {
        when(outbox.countByDeadLetteredTrue()).thenReturn(2L);
        when(outbox.countAcknowledgedDeadletters()).thenReturn(1L);
        when(outbox.countRecoveryAuditByAction("RETRY")).thenReturn(3L);
        when(outbox.countRecoveryAuditByAction("ACKNOWLEDGE")).thenReturn(1L);
        when(outbox.findOldestOpenDeadletterCreatedAt()).thenReturn(NOW.minusSeconds(7200));

        metrics = new MessagingMetrics(outbox, inbox, Clock.fixed(NOW, ZoneOffset.UTC), registry);
        collectGarbage();

        assertThat(registry.get("parkio.outbox.deadlettered.count").gauge().value()).isEqualTo(2.0);
        assertThat(registry.get("parkio.outbox.deadlettered.acknowledged.count").gauge().value()).isEqualTo(1.0);
        assertThat(registry.get("parkio.outbox.recovery.retry.count").gauge().value()).isEqualTo(3.0);
        assertThat(registry.get("parkio.outbox.recovery.acknowledged.count").gauge().value()).isEqualTo(1.0);
        assertThat(registry.get("parkio.outbox.deadlettered.oldest.age.seconds").gauge().value()).isEqualTo(7200.0);
    }

    @Test
    void noOpenDeadLetterReportsZero() {
        when(outbox.countByDeadLetteredTrue()).thenReturn(0L);
        when(outbox.findOldestOpenDeadletterCreatedAt()).thenReturn(null);

        metrics = new MessagingMetrics(outbox, inbox, Clock.fixed(NOW, ZoneOffset.UTC), registry);
        collectGarbage();

        assertThat(registry.get("parkio.outbox.deadlettered.count").gauge().value()).isZero();
        assertThat(registry.get("parkio.outbox.deadlettered.oldest.age.seconds").gauge().value()).isZero();
    }

    /**
     * DB-5: Prometheus asks every 15 seconds. The four counts that no alert needs within the minute read the database
     * once a minute, one of them the whole inbox; the backlog gauges read it on every scrape.
     */
    @Test
    void theSlowCountsAreReadOnceAMinuteAndTheBacklogOnEveryScrape() {
        MutableClock time = new MutableClock(NOW);
        when(inbox.count()).thenReturn(40L, 41L);
        when(outbox.countAcknowledgedDeadletters()).thenReturn(3L);
        when(outbox.countRecoveryAuditByAction("RETRY")).thenReturn(2L);
        when(outbox.countRecoveryAuditByAction("ACKNOWLEDGE")).thenReturn(1L);
        when(outbox.countByPublishedFalseAndDeadLetteredFalse()).thenReturn(5L);
        when(outbox.countByDeadLetteredTrue()).thenReturn(4L);
        when(outbox.findOldestUnpublishedCreatedAt()).thenReturn(NOW.minusSeconds(30));
        when(outbox.findOldestOpenDeadletterCreatedAt()).thenReturn(NOW.minusSeconds(7200));
        metrics = new MessagingMetrics(outbox, inbox, time, registry);

        for (int scrape = 0; scrape < 4; scrape++) {
            time.now = NOW.plusSeconds(15L * scrape);
            assertThat(gauge("parkio.inbox.processed.count")).isEqualTo(40.0);
            assertThat(gauge("parkio.outbox.deadlettered.acknowledged.count")).isEqualTo(3.0);
            assertThat(gauge("parkio.outbox.recovery.retry.count")).isEqualTo(2.0);
            assertThat(gauge("parkio.outbox.recovery.acknowledged.count")).isEqualTo(1.0);
            assertThat(gauge("parkio.outbox.unpublished.count")).isEqualTo(5.0);
            assertThat(gauge("parkio.outbox.deadlettered.count")).isEqualTo(4.0);
            assertThat(gauge("parkio.outbox.oldest.unpublished.age.seconds")).isEqualTo(30.0 + 15 * scrape);
            assertThat(gauge("parkio.outbox.deadlettered.oldest.age.seconds")).isEqualTo(7200.0 + 15 * scrape);
        }

        verify(outbox, times(4)).countByPublishedFalseAndDeadLetteredFalse();
        verify(outbox, times(4)).countByDeadLetteredTrue();
        verify(outbox, times(4)).findOldestUnpublishedCreatedAt();
        verify(outbox, times(4)).findOldestOpenDeadletterCreatedAt();
        verify(inbox, times(1)).count();
        verify(outbox, times(1)).countAcknowledgedDeadletters();
        verify(outbox, times(1)).countRecoveryAuditByAction("RETRY");
        verify(outbox, times(1)).countRecoveryAuditByAction("ACKNOWLEDGE");

        time.now = NOW.plusSeconds(60);
        assertThat(gauge("parkio.inbox.processed.count")).as("a minute after the first read").isEqualTo(41.0);
    }

    /** A count that failed is not kept for the minute: that scrape reports none, and the next one asks again. */
    @Test
    void aFailedCountIsAskedForAgainByTheNextScrape() {
        when(inbox.count()).thenThrow(new IllegalStateException("synthetic")).thenReturn(40L);
        metrics = new MessagingMetrics(outbox, inbox, Clock.fixed(NOW, ZoneOffset.UTC), registry);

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
