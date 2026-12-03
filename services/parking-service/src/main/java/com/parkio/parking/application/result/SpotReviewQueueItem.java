package com.parkio.parking.application.result;

import com.parkio.parking.domain.ParkingSpot;
import java.time.Instant;
import java.util.Objects;

/**
 * A spot waiting for a human review decision, as the moderation review queue shows it
 * (#808): the spot, and the moment after which its report can no longer be published
 * ({@code ModerationPolicy#publishableUntil}). Its age comes from {@code spot.createdAt()},
 * never from {@code updatedAt}.
 */
public record SpotReviewQueueItem(ParkingSpot spot, Instant publishableUntil) {

    public SpotReviewQueueItem {
        Objects.requireNonNull(spot, "spot");
        Objects.requireNonNull(publishableUntil, "publishableUntil");
    }
}
