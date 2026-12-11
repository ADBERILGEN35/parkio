package com.parkio.parking.application.result;

import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSpot;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;

/**
 * A spot waiting for a human review decision, as the moderation review queue shows it
 * (#808): the spot, and the moment after which its report can no longer be published
 * ({@code ModerationPolicy#publishableUntil}). Its age comes from {@code spot.createdAt()},
 * never from {@code updatedAt}. {@code submittedByRequester} says whether the moderator reading
 * the queue submitted the spot: they may not decide on it.
 *
 * <p>{@code approvalTooLate} and {@code reviewSecondsLeft} are decided with the server clock when the
 * queue is read, so a reviewer's own clock cannot make the queue promise a publication the approval
 * would refuse.
 */
public record SpotReviewQueueItem(
        ParkingSpot spot,
        Instant publishableUntil,
        boolean submittedByRequester,
        boolean approvalTooLate,
        long reviewSecondsLeft) {

    public SpotReviewQueueItem {
        Objects.requireNonNull(spot, "spot");
        Objects.requireNonNull(publishableUntil, "publishableUntil");
        if (reviewSecondsLeft < 0) {
            throw new IllegalArgumentException("reviewSecondsLeft must not be negative");
        }
    }

    /**
     * {@code spot} in the queue as read at {@code now}. An approval at {@code now} would no longer publish
     * it by the rule the approval applies ({@link ModerationPolicy#isStillPublishable}); otherwise the
     * whole seconds left until {@code publishableUntil}, rounded down, so a countdown from them never
     * outlasts the deadline.
     */
    public static SpotReviewQueueItem at(
            ParkingSpot spot, ModerationPolicy policy, boolean submittedByRequester, Instant now) {
        Instant publishableUntil = policy.publishableUntil(spot.createdAt());
        boolean approvalTooLate = !policy.isStillPublishable(spot.createdAt(), now);
        long reviewSecondsLeft = approvalTooLate ? 0 : Duration.between(now, publishableUntil).getSeconds();
        return new SpotReviewQueueItem(
                spot, publishableUntil, submittedByRequester, approvalTooLate, reviewSecondsLeft);
    }
}
