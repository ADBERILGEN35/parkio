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
 *
 * <p>{@code wasPublished} says whether other users could see the spot at any time before the
 * rejection (it was published: {@link ParkingSpot#activatedAt()} is set, also for spots older than
 * the field). The owner is charged only for a spot that was published.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        Source source,
        RejectionReasonCode reasonCode,
        Instant occurredAt,
        boolean appliedAfterEnd,
        boolean wasPublished) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotRejectionApplied";

    /** The kind of decider, as far as the owner is told. */
    public enum Source {
        AI,
        MODERATOR
    }

    public static ParkingSpotRejectionAppliedEvent of(ParkingSpot spot, Source source, Instant occurredAt) {
        ParkingSpotRejection rejection = spot.rejection();
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(), source,
                rejection != null ? rejection.code() : RejectionReasonCode.OTHER, occurredAt, false,
                spot.activatedAt() != null);
    }

    /**
     * A moderator's case rejection that reached a published spot after it ended (expired or taken): the
     * spot keeps its final state, and the owner is charged and told as for a live spot.
     */
    public static ParkingSpotRejectionAppliedEvent afterEnd(ParkingSpot spot, Instant occurredAt) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(),
                Source.MODERATOR, RejectionReasonCode.MANUAL_MODERATOR_REJECTION, occurredAt, true,
                spot.activatedAt() != null);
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
