package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/** Local copy of gamification-service's {@code PointsEarned} payload (event-contracts.md). */
public record PointsEarnedEvent(
        UUID eventId,
        UUID userId,
        long points,
        String sourceType,
        long totalPoints,
        UUID relatedEventId,
        Instant occurredAt) {

    /** The source of the reward gamification-service pays the owner of a share. */
    public static final String SOURCE_PARKING_UPLOAD = "PARKING_UPLOAD";

    /**
     * Whether this is the reward for a share: gamification-service pays it when the spot is published and names
     * that event ({@code ParkingSpotActivated}) as {@code relatedEventId}, so the reward can join the owner's
     * notice of the publication.
     */
    public boolean isUploadReward() {
        return SOURCE_PARKING_UPLOAD.equals(sourceType) && relatedEventId != null;
    }
}
