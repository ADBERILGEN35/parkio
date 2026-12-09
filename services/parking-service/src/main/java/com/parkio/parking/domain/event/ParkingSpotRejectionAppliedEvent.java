package com.parkio.parking.domain.event;

import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotRejection;
import com.parkio.parking.domain.RejectionReasonCode;
import java.time.Instant;
import java.util.UUID;

/**
 * Tells the owner's side of the platform that a rejection ended a share: the AI gate rejected
 * the photo, or a moderator rejected the spot, in the review queue or on a case. Emitted only
 * when the rejection changed the spot, so a decision that was ignored says nothing.
 *
 * <p>Made for the owner to read: it says what kind of decider rejected, never who, and gives the
 * reason as a code the clients translate. It carries no moderator id, no note and no free text.
 * It is a type of its own because moderation-service opens a case from the legacy
 * {@code ParkingSpotRejected}.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        Source source,
        RejectionReasonCode reasonCode,
        Instant occurredAt) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotRejectionApplied";

    /** The kind of decider, as far as the owner is told. */
    public enum Source {
        AI,
        MODERATOR
    }

    public static ParkingSpotRejectionAppliedEvent of(ParkingSpot spot, Source source, Instant occurredAt) {
        ParkingSpotRejection rejection = spot.rejection();
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(), source,
                rejection != null ? rejection.code() : RejectionReasonCode.OTHER, occurredAt);
    }

    @Override
    public UUID aggregateId() {
        return parkingSpotId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
