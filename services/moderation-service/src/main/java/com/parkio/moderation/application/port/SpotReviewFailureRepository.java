package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.UUID;

/**
 * The spots whose review ended in parking-service ({@code ParkingSpotReviewFailed}, #814). Such a
 * spot is never published and parking-service ignores any decision about it, so moderation
 * refuses decisions on it and opens no new case for it.
 */
public interface SpotReviewFailureRepository {

    /** Records that the spot's review failed, with parking-service's reason. The first record is kept. */
    void record(UUID parkingSpotId, String reason, Instant failedAt, Instant recordedAt);

    boolean hasFailed(UUID parkingSpotId);
}
