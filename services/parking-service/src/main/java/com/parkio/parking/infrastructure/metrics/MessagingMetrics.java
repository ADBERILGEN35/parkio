package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.platform.metrics.CachedCount;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Outbox/inbox backlog gauges exported at {@code /actuator/prometheus}.
 *
 * <p>The backlog gauges issue one cheap indexed COUNT/MIN query per scrape (15s locally), never on
 * the request path. The inbox, acknowledged dead-letter and recovery-audit counts, which no alert
 * needs within the minute, are read at most once per {@link #COUNT_CACHE_TTL}. Alert on a growing
 * {@code parkio.outbox.unpublished.count} or {@code parkio.outbox.oldest.unpublished.age.seconds}: it
 * means the outbox relay is not draining to Kafka.
 *
 * <p>parking-service has no JPA mapping for {@code inbox_events} (the Kafka consumer
 * dedups with a native INSERT), so the inbox gauge counts via {@link JdbcTemplate}.
 */
@Component
public class MessagingMetrics {

    /** How long the slow-moving counts are reused, however often they are scraped. */
    static final Duration COUNT_CACHE_TTL = Duration.ofSeconds(60);

    private final OutboxEventJpaRepository outbox;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final CachedCount inboxProcessed;
    private final CachedCount acknowledgedDeadletters;
    private final CachedCount recoveryRetries;
    private final CachedCount recoveryAcknowledgements;

    public MessagingMetrics(OutboxEventJpaRepository outbox, JdbcTemplate jdbc,
                            Clock clock, MeterRegistry registry) {
        this.outbox = outbox;
        this.jdbc = jdbc;
        this.clock = clock;
        this.inboxProcessed = new CachedCount(clock, COUNT_CACHE_TTL, this::readInboxProcessedCount);
        this.acknowledgedDeadletters = new CachedCount(clock, COUNT_CACHE_TTL, outbox::countAcknowledgedDeadletters);
        this.recoveryRetries = new CachedCount(clock, COUNT_CACHE_TTL, () -> outbox.countRecoveryAuditByAction("RETRY"));
        this.recoveryAcknowledgements =
                new CachedCount(clock, COUNT_CACHE_TTL, () -> outbox.countRecoveryAuditByAction("ACKNOWLEDGE"));
        Gauge.builder("parkio.outbox.unpublished.count", this,
                        m -> m.outbox.countByPublishedFalseAndDeadLetteredFalse())
                .description("Relayable outbox rows not yet published to Kafka (excludes dead-lettered)")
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
        Gauge.builder("parkio.outbox.oldest.unpublished.age.seconds", this,
                        MessagingMetrics::oldestUnpublishedAgeSeconds)
                .description("Age of the oldest relayable outbox row (0 when the backlog is empty)")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder("parkio.inbox.processed.count", this, MessagingMetrics::inboxProcessedCount)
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

    double inboxProcessedCount() {
        return inboxProcessed.get();
    }

    private long readInboxProcessedCount() {
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM inbox_events", Long.class);
        return count == null ? 0L : count;
    }
}
