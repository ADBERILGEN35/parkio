package com.parkio.notification.infrastructure.metrics;

import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.infrastructure.persistence.jpa.NotificationDeliveryAttemptJpaRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Delivery-attempt backlog gauges exported at {@code /actuator/prometheus}:
 * {@code parkio.notification.delivery.{pending,sent,failed,skipped}.count}.
 *
 * <p>The pending gauge counts live through its partial index on every scrape. The other three statuses make up
 * nearly the whole table and have no index, so one grouped count serves all three and is reused for
 * {@code parkio.notification.delivery.metrics.terminal-refresh} (one minute by default). Alert on a growing
 * pending count (worker not draining) or a rising failed count (provider or token problems). Worker outcome rates
 * live next to the worker itself ({@code parkio.notification.delivery.worker.*}).
 */
@Component
public class NotificationDeliveryMetrics {

    private final NotificationDeliveryAttemptJpaRepository attempts;
    private final Clock clock;
    private final Duration terminalRefresh;
    private Map<DeliveryStatus, Long> terminalCounts = Map.of();
    private Instant terminalCountedAt;

    @Autowired
    public NotificationDeliveryMetrics(NotificationDeliveryAttemptJpaRepository attempts, MeterRegistry registry,
                                       Clock clock,
                                       @Value("${parkio.notification.delivery.metrics.terminal-refresh:PT1M}")
                                       Duration terminalRefresh) {
        this.attempts = attempts;
        this.clock = clock;
        this.terminalRefresh = terminalRefresh;
        Gauge.builder("parkio.notification.delivery.pending.count", this,
                        m -> m.attempts.countByStatus(DeliveryStatus.PENDING))
                .description("Delivery attempts queued or awaiting retry")
                .register(registry);
        registerTerminal(registry, "parkio.notification.delivery.sent.count", DeliveryStatus.SENT,
                "Delivery attempts successfully handed off to the provider");
        registerTerminal(registry, "parkio.notification.delivery.failed.count", DeliveryStatus.FAILED,
                "Delivery attempts permanently failed after exhausting retries");
        registerTerminal(registry, "parkio.notification.delivery.skipped.count", DeliveryStatus.SKIPPED,
                "Delivery attempts intentionally skipped (e.g. no active device token)");
    }

    private void registerTerminal(MeterRegistry registry, String name, DeliveryStatus status, String description) {
        Gauge.builder(name, this, m -> m.terminalCount(status))
                .description(description)
                .register(registry);
    }

    private synchronized long terminalCount(DeliveryStatus status) {
        Instant now = clock.instant();
        if (terminalCountedAt == null || !now.isBefore(terminalCountedAt.plus(terminalRefresh))) {
            Map<DeliveryStatus, Long> counts = new EnumMap<>(DeliveryStatus.class);
            for (Object[] row : attempts.countByStatusExcept(DeliveryStatus.PENDING)) {
                counts.put((DeliveryStatus) row[0], ((Number) row[1]).longValue());
            }
            terminalCounts = counts;
            terminalCountedAt = now;
        }
        return terminalCounts.getOrDefault(status, 0L);
    }
}
