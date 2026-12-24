package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.domain.ParkingSpotStatus;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

/**
 * Parking-spot lifecycle gauges exported at {@code /actuator/prometheus}:
 * {@code parkio.parking.{active,verified,suspicious,expired}.count} and
 * {@code parkio.parking.expiry.overdue.count}, the spots that ended but are still open.
 *
 * <p>The gauges read {@link ParkingSpotStatusCounts}: one count per status at most once a minute,
 * shared with the moderation gauges, not one query per gauge per scrape. The expiry job
 * additionally exposes the {@code parkio.parking.expiry.job.expired.count} counter
 * (see {@code ParkingExpiryJob}).
 */
@Component
public class ParkingSpotMetrics {

    private final ParkingSpotStatusCounts counts;

    public ParkingSpotMetrics(ParkingSpotStatusCounts counts, MeterRegistry registry) {
        this.counts = counts;
        register(registry, "parkio.parking.active.count", ParkingSpotStatus.ACTIVE,
                "Parking spots currently ACTIVE");
        register(registry, "parkio.parking.verified.count", ParkingSpotStatus.VERIFIED,
                "Parking spots currently VERIFIED");
        register(registry, "parkio.parking.suspicious.count", ParkingSpotStatus.SUSPICIOUS,
                "Parking spots currently SUSPICIOUS");
        register(registry, "parkio.parking.expired.count", ParkingSpotStatus.EXPIRED,
                "Parking spots in the terminal EXPIRED state");
        Gauge.builder("parkio.parking.expiry.overdue.count", this, m -> m.counts.expiryOverdue())
                .description("Open spots that ended more than " + ParkingSpotStatusCounts.EXPIRY_OVERDUE_GRACE.toMinutes()
                        + "m ago, which the expiry job should already have expired")
                .register(registry);
    }

    private void register(MeterRegistry registry, String name, ParkingSpotStatus status, String description) {
        Gauge.builder(name, this, m -> m.counts.count(status))
                .description(description)
                .register(registry);
    }
}
