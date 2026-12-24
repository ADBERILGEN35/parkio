package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotRejectionApplied} payload (event-contracts.md): a rejection
 * ended the owner's share, decided by the AI gate or by a moderator. Made for the owner to read; it carries no
 * penalty. {@code source} and {@code reasonCode} stay strings so a value this copy does not know is handled here
 * instead of failing the deserialization.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String source,
        String reasonCode,
        Instant occurredAt,
        Boolean appliedAfterEnd,
        Boolean wasPublished) {

    public static final String TYPE = "ParkingSpotRejectionApplied";

    public static final String REASON_OTHER = "OTHER";

    /** The kinds of decider the contract names. */
    public static final Set<String> SOURCES = Set.of("AI", "MODERATOR");

    /** The codes the clients translate (rejection.codes); the list is append-only on the producer's side. */
    public static final Set<String> REASON_CODES = Set.of(
            "CLEARLY_UNRELATED_CONTENT", "INDOOR_SCENE", "SELFIE_OR_PERSONAL_PHOTO", "FOOD_OR_RANDOM_OBJECT",
            "SCREENSHOT_OR_DOCUMENT", "NO_ROAD_OR_PARKING_CONTEXT", "UNUSABLE_IMAGE", "IMAGE_TOO_DARK",
            "IMAGE_TOO_BLURRY", "IMAGE_CORRUPTED", "LEGALITY_CONCERN", "DUPLICATE_SUBMISSION",
            "MANUAL_MODERATOR_REJECTION", REASON_OTHER);

    /**
     * Refuses a payload that breaks the contract, so the record is retried and dead-lettered rather than read as a
     * rejection of nobody's spot or by an unknown decider.
     */
    public void requireValid() {
        if (eventId == null || parkingSpotId == null || ownerUserId == null || source == null
                || !SOURCES.contains(source)) {
            throw new IllegalArgumentException(TYPE + " needs eventId, parkingSpotId, ownerUserId and a source of "
                    + SOURCES);
        }
    }

    /**
     * A moderator's rejection that reached the spot after it had ended (C5, additive); absent in older events,
     * read as false.
     */
    public boolean isAppliedAfterEnd() {
        return Boolean.TRUE.equals(appliedAfterEnd);
    }

    /** Other users could see the spot before it was rejected; absent in older events, which then do not say. */
    public boolean isOfPublishedSpot() {
        return Boolean.TRUE.equals(wasPublished);
    }

    /** A code added on the producer's side after this copy is shown as {@code OTHER}, which every client knows. */
    public String knownReasonCode() {
        return reasonCode != null && REASON_CODES.contains(reasonCode) ? reasonCode : REASON_OTHER;
    }
}
