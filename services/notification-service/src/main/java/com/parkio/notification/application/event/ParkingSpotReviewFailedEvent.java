package com.parkio.notification.application.event;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the fields notification-service reads from parking-service's {@code ParkingSpotReviewFailed}
 * (event-contracts.md): the spot was never published because it could not be reviewed in time.
 */
public record ParkingSpotReviewFailedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String reason,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotReviewFailed";

    /** Sent only by parking-service's one-off re-emission for the spots of erased owners; the owner is the sentinel. */
    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    /**
     * The fixed id of parking-service's one-off re-emission of an old failure for moderation-service: the same
     * derivation as the producer's, so the owner is not told again about a spot that failed long ago.
     */
    public static UUID reemissionEventId(UUID parkingSpotId) {
        return UUID.nameUUIDFromBytes((TYPE + "|reemission|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
    }

    /** A failure the owner should hear about: a live one, not a re-emission or an erased owner's spot. */
    public boolean isLiveFailure() {
        return ownerUserId != null && parkingSpotId != null && !REASON_OWNER_ERASED.equals(reason)
                && !reemissionEventId(parkingSpotId).equals(eventId);
    }
}
