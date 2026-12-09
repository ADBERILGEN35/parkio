package com.parkio.gamification.infrastructure.metrics;

import com.parkio.gamification.infrastructure.lifecycle.SpotRejectionPenaltyHousekeeping;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import org.springframework.stereotype.Component;

/**
 * Moderator decisions that name the spot's owner and have waited longer than
 * {@code parkio.gamification.rejection-penalty.waiting-alert-after} for parking-service's
 * {@code ParkingSpotRejectionApplied}. A decision parking-service ignored stays here until the
 * retention deletes it, so single rows are normal; a steady rise means parking-service applies
 * rejections without publishing the event (for example after a rollback).
 */
@Component
public class RejectionPenaltyMetrics {

    public RejectionPenaltyMetrics(SpotRejectionPenaltyHousekeeping housekeeping, Clock clock,
                                   MeterRegistry registry) {
        Gauge.builder("parkio.gamification.rejection.penalty.waiting.count", housekeeping,
                        h -> h.waitingCount(clock.instant()))
                .description("Owner-naming rejection decisions still waiting for parking-service's applied rejection")
                .register(registry);
    }
}
