package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The spots whose review ended in parking-service ({@code ParkingSpotReviewFailed}, #814). Such a
 * spot is never published and parking-service ignores any decision about it, so moderation
 * refuses decisions on it and opens no new case for it. The same holds for a spot whose photo the
 * automatic check refused ({@code ParkingSpotRejectionApplied} from the AI, reason {@code AI_REJECTED})
 * and for one its owner took back before it was published ({@code ParkingSpotExpired}, reason
 * {@code WITHDRAWN_BY_OWNER}).
 * Account erasure records the spots of the erased owner here too, with reason {@code OWNER_ERASED}
 * (#841): parking-service ended them in its own erasure and sends no event for them.
 */
public interface SpotReviewFailureRepository {

    /** Records that the spot's review failed, with parking-service's reason. The first record is kept. */
    void record(UUID parkingSpotId, String reason, Instant failedAt, Instant recordedAt);

    boolean hasFailed(UUID parkingSpotId);

    /** parking-service's reason for the spot's first recorded failure; empty if its review did not fail. */
    Optional<String> findReason(UUID parkingSpotId);

    /** As {@link #findReason}, for several spots: by spot id, spots whose review did not fail are absent. */
    Map<UUID, String> findReasons(Collection<UUID> parkingSpotIds);

    /**
     * Spots with a recorded failure whose own case ({@code PARKING_SPOT}) is still open
     * ({@code OPEN} or {@code IN_REVIEW}), at most {@code limit}, by spot id.
     */
    List<UUID> findFailedSpotsWithAnOpenCase(int limit);
}
