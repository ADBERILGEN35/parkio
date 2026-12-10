package com.parkio.user.infrastructure.metrics;

import com.parkio.user.infrastructure.persistence.jpa.InboxEventJpaRepository;
import com.parkio.user.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Outbox/inbox backlog gauges exported at {@code /actuator/prometheus}.
 *
 * <p>Each gauge issues one cheap COUNT/MIN query per scrape (15s locally), never on the
 * request path. Alert on a growing {@code parkio.outbox.unpublished.count} or
 * {@code parkio.outbox.oldest.unpublished.age.seconds}: it means the outbox relay is
 * not draining to Kafka.
 *
 * <p>The processed-inbox table holds every consumed event for the retention period and has no index that a count
 * could use, so its gauge reuses one count for {@code parkio.messaging.metrics.inbox-count-refresh} (one minute by
 * default) instead of counting the table on every scrape.
 */
@Component
public class MessagingMetrics {

    private final OutboxEventJpaRepository outbox;
    private final InboxEventJpaRepository inbox;
    private final Clock clock;
    private final Duration inboxCountRefresh;
    private long inboxCount;
    private Instant inboxCountedAt;

    public MessagingMetrics(OutboxEventJpaRepository outbox, InboxEventJpaRepository inbox,
                            Clock clock, MeterRegistry registry,
                            @Value("${parkio.messaging.metrics.inbox-count-refresh:PT1M}") Duration inboxCountRefresh) {
        this.outbox = outbox;
        this.inbox = inbox;
        this.clock = clock;
        this.inboxCountRefresh = inboxCountRefresh;
        Gauge.builder("parkio.outbox.unpublished.count", this,
                        m -> m.outbox.countByPublishedFalseAndDeadLetteredFalse())
                .description("Relayable outbox rows not yet published to Kafka (excludes dead-lettered)")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.count", this, m -> m.outbox.countByDeadLetteredTrue())
                .description("Open dead-lettered outbox rows awaiting operator inspection/redrive")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.acknowledged.count", this,
                        m -> m.outbox.countAcknowledgedDeadletters())
                .description("Dead-lettered outbox rows intentionally acknowledged/suppressed by an operator")
                .register(registry);
        Gauge.builder("parkio.outbox.deadlettered.oldest.age.seconds", this,
                        MessagingMetrics::oldestOpenDeadletterAgeSeconds)
                .description("Age of the oldest open dead-lettered outbox row (0 when none are open)")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder("parkio.outbox.recovery.retry.count", this,
                        m -> m.outbox.countRecoveryAuditByAction("RETRY"))
                .description("Outbox dead-letter retry actions recorded by operators")
                .register(registry);
        Gauge.builder("parkio.outbox.recovery.acknowledged.count", this,
                        m -> m.outbox.countRecoveryAuditByAction("ACKNOWLEDGE"))
                .description("Outbox dead-letter acknowledge actions recorded by operators")
                .register(registry);
        Gauge.builder("parkio.outbox.oldest.unpublished.age.seconds", this,
                        MessagingMetrics::oldestUnpublishedAgeSeconds)
                .description("Age of the oldest relayable outbox row (0 when the backlog is empty)")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder("parkio.inbox.processed.count", this, MessagingMetrics::processedInboxCount)
                .description("Processed inbox rows currently retained for consumer dedup")
                .register(registry);
    }

    /** A failed count is not cached, so the next scrape tries again. */
    synchronized double processedInboxCount() {
        Instant now = clock.instant();
        if (inboxCountedAt == null || !now.isBefore(inboxCountedAt.plus(inboxCountRefresh))) {
            inboxCount = inbox.count();
            inboxCountedAt = now;
        }
        return inboxCount;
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
