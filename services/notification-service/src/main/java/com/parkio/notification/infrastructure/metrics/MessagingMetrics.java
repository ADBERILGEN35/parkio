package com.parkio.notification.infrastructure.metrics;

import com.parkio.notification.infrastructure.persistence.jpa.InboxEventJpaRepository;
import com.parkio.notification.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.platform.metrics.CachedCount;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * Outbox/inbox backlog gauges exported at {@code /actuator/prometheus}.
 *
 * <p>The backlog gauges issue one cheap indexed COUNT/MIN query per scrape (15s locally),
 * never on the request path. The inbox, acknowledged dead-letter and recovery-audit counts,
 * which no alert needs within the minute, are read at most once per {@link #COUNT_CACHE_TTL}.
 * Alert on a growing {@code parkio.outbox.unpublished.count} or
 * {@code parkio.outbox.oldest.unpublished.age.seconds}: it means the outbox relay is
 * not draining to Kafka. Since U05 this outbox also carries erasure ACKs, so a
 * dead-lettered row ({@code parkio.outbox.deadlettered.count}) can hold up an account
 * erasure until an operator redrives it.
 */
@Component
public class MessagingMetrics {

    static final Duration COUNT_CACHE_TTL = Duration.ofSeconds(60);

    private final OutboxEventJpaRepository outbox;
    private final Clock clock;
    private final CachedCount inboxProcessed;
    private final CachedCount acknowledgedDeadletters;
    private final CachedCount recoveryRetries;
    private final CachedCount recoveryAcknowledgements;

    public MessagingMetrics(OutboxEventJpaRepository outbox, InboxEventJpaRepository inbox,
                            Clock clock, MeterRegistry registry) {
        this.outbox = outbox;
        this.clock = clock;
        this.inboxProcessed = new CachedCount(clock, COUNT_CACHE_TTL, inbox::count);
        this.acknowledgedDeadletters =
                new CachedCount(clock, COUNT_CACHE_TTL, outbox::countAcknowledgedDeadletters);
        this.recoveryRetries =
                new CachedCount(clock, COUNT_CACHE_TTL, () -> outbox.countRecoveryAuditByAction("RETRY"));
        this.recoveryAcknowledgements =
                new CachedCount(clock, COUNT_CACHE_TTL, () -> outbox.countRecoveryAuditByAction("ACKNOWLEDGE"));
        Gauge.builder("parkio.outbox.unpublished.count", this, m -> m.outbox.countByPublishedFalseAndDeadLetteredFalse())
                .description("Outbox rows not yet published to Kafka")
                .register(registry);
        Gauge.builder("parkio.outbox.oldest.unpublished.age.seconds", this,
                        MessagingMetrics::oldestUnpublishedAgeSeconds)
                .description("Age of the oldest unpublished outbox row (0 when the backlog is empty)")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.count", this, m -> m.outbox.countByDeadLetteredTrue())
                .description("Open dead-lettered outbox rows awaiting operator inspection/redrive")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.acknowledged.count", this,
                        m -> m.acknowledgedDeadletters.get())
                .description("Dead-lettered outbox rows intentionally acknowledged/suppressed by an operator")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.oldest.age.seconds", this,
                        MessagingMetrics::oldestOpenDeadletterAgeSeconds)
                .description("Age of the oldest open dead-lettered outbox row (0 when none are open)")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder("parkio.outbox.recovery.retry.count", this,
                        m -> m.recoveryRetries.get())
                .description("Outbox dead-letter retry actions recorded by operators")
                .register(registry);
        Gauge.builder("parkio.outbox.recovery.acknowledged.count", this,
                        m -> m.recoveryAcknowledgements.get())
                .description("Outbox dead-letter acknowledge actions recorded by operators")
                .register(registry);
        Gauge.builder("parkio.inbox.processed.count", this, m -> m.inboxProcessed.get())
                .description("Processed inbox rows currently retained for consumer dedup")
                .register(registry);
    }

    double oldestUnpublishedAgeSeconds() {
        return ageSeconds(outbox.findOldestUnpublishedCreatedAt());
    }

    double oldestOpenDeadletterAgeSeconds() {
        return ageSeconds(outbox.findOldestOpenDeadletterCreatedAt());
    }

    private double ageSeconds(Instant oldest) {
        if (oldest == null) {
            return 0.0;
        }
        return Math.max(0.0, Duration.between(oldest, clock.instant()).toMillis() / 1000.0);
    }
}
