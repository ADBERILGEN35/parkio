package com.parkio.parking.domain.event;

import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a spot was moved to the terminal {@link ParkingSpotStatus#REVIEW_FAILED}
 * state: it was still pending (AI gate or human review) when it reached
 * {@code max-publishable-age}, an approval arrived after that age, or the bounded AI
 * validation retries were exhausted.
 *
 * <p>Downstream this is the signal to tell the owner their submission could not be
 * reviewed and invite them to resubmit; it is never a penalty, since the failure is the
 * platform's, not the contributor's.
 */
public record ParkingSpotReviewFailedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        UUID mediaId,
        ParkingSpotStatus previousStatus,
        String reason,
        int attempts,
        Instant occurredAt) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotReviewFailed";

    /** Bounded AI publication-gate retries were exhausted without a verdict. */
    public static final String REASON_RETRIES_EXHAUSTED = "MODERATION_RETRIES_EXHAUSTED";
    /**
     * Legacy: the human review window elapsed without a moderator decision. No longer
     * emitted (a breached review window is only recorded); kept because older status-history
     * rows carry it.
     */
    public static final String REASON_REVIEW_TIMEOUT = "MODERATION_REVIEW_TIMEOUT";
    /**
     * The spot reached {@code maxPublishableAge} from creation without being published:
     * either an approval arrived after that age, or the spot was still pending (AI gate or
     * human review) when the moderation timeout job found it at that age. Publishing would
     * advertise a fresh TTL for an availability report that is already untrustworthy.
     */
    public static final String REASON_STALE_BEFORE_PUBLICATION = "STALE_BEFORE_PUBLICATION";
    /**
     * The spot's owner was erased (#841). Never emitted live: the erasure publishes nothing (#816).
     * Only the opt-in one-off re-emission sends it, for spots the erasure sentinel owns, so that
     * moderation-service closes their moderation. The same string as the erasure's status-history
     * reason ({@code AccountErasureHandler.REASON_OWNER_ERASED}).
     */
    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    /**
     * The owner's account was suspended while the spot waited for review. Emitted live; no penalty, and
     * the owner is not told about this ending.
     */
    public static final String REASON_OWNER_SUSPENDED = ParkingSpotExpiredEvent.REASON_OWNER_SUSPENDED;

    public static ParkingSpotReviewFailedEvent of(ParkingSpot spot, ParkingSpotStatus previousStatus,
                                                  String reason, Instant occurredAt) {
        return new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(),
                spot.mediaId(), previousStatus, reason, spot.moderationAttempts(), occurredAt);
    }

    /**
     * The failure of a spot that is already {@link ParkingSpotStatus#REVIEW_FAILED}, emitted again
     * for consumers that acknowledged the first event without acting on it (#814). It carries the
     * spot's recorded transition: {@code previousStatus}, {@code reason} and {@code occurredAt}
     * come from its status history, not from now.
     */
    public static ParkingSpotReviewFailedEvent reemissionOf(ParkingSpot spot, ParkingSpotStatus previousStatus,
                                                            String reason, Instant occurredAt) {
        return new ParkingSpotReviewFailedEvent(reemissionEventId(spot.id()), spot.id(), spot.ownerUserId(),
                spot.mediaId(), previousStatus, reason, spot.moderationAttempts(), occurredAt);
    }

    /**
     * The eventId of a spot's re-emitted failure. It is the same on every run, so the outbox
     * ({@code uq_outbox_events_event_id}) and each consumer's inbox keep it once.
     */
    public static UUID reemissionEventId(UUID parkingSpotId) {
        return UUID.nameUUIDFromBytes(
                (TYPE + "|reemission|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * The end of a spot the erasure sentinel owns, emitted once for moderation-service (#841): the
     * owner's erasure ended the spot (or found it already closed) and published nothing, and a case an
     * AI result or a report opened on it before moderation-service kept spot owners stayed open there.
     *
     * <p>{@code reason} is {@link #REASON_OWNER_ERASED} whatever ended the spot, and the owner is the
     * spot's, which is the sentinel: the erased user's id is no longer anywhere on the spot.
     * {@code previousStatus} and {@code occurredAt} are the status-history row that recorded the spot's
     * end, never the clock: the erasure stamps its {@code OWNER_ERASED} row from the spot's own last
     * change, not with the time of the erasure (#837). {@code mediaId} is null once the erasure has
     * cleared the photo. The spot may be {@code REVIEW_FAILED}, {@code EXPIRED}, {@code FILLED} or
     * {@code REJECTED}: for moderation-service the event means the spot takes no more decisions.
     */
    public static ParkingSpotReviewFailedEvent ownerErasedReemissionOf(ParkingSpot spot, ParkingSpotStatus previousStatus,
                                                                       Instant occurredAt) {
        return new ParkingSpotReviewFailedEvent(ownerErasedReemissionEventId(spot.id()), spot.id(), spot.ownerUserId(),
                spot.mediaId(), previousStatus, REASON_OWNER_ERASED, spot.moderationAttempts(), occurredAt);
    }

    /**
     * The eventId of an erased owner's spot's re-emitted end. Fixed per spot, so a re-run dedups in
     * the outbox and in every consumer's inbox, and named apart from {@link #reemissionEventId}, so
     * the two re-emissions of one spot never share an id.
     */
    public static UUID ownerErasedReemissionEventId(UUID parkingSpotId) {
        return UUID.nameUUIDFromBytes(
                (TYPE + "|owner-erased-reemission|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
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
