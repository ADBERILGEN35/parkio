package com.parkio.parking.application;

import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ReviewFailureReemissionSource;
import com.parkio.parking.application.port.ReviewFailureReemissionSource.ReviewFailure;
import com.parkio.parking.application.port.ReviewFailureReemissionSource.SpotEnd;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * One-time re-emission of {@link ParkingSpotReviewFailedEvent} for the spots already in
 * {@code REVIEW_FAILED} (#814). moderation-service acknowledged those events without acting on
 * them before it consumed the event, so the spots' moderation cases stayed open; re-emitting
 * through this service's own outbox lets moderation-service close them, with no cross-service
 * database access.
 *
 * <p>Each spot's event has a fixed id ({@link ParkingSpotReviewFailedEvent#reemissionEventId}),
 * and a spot whose event is already in the outbox is skipped, so a second run appends nothing
 * new; moderation-service's inbox and its handler ignore a repeat as well. The event carries the
 * spot's recorded failure (previous status, reason and time from its status history). A spot
 * without such a history row is reported and not re-emitted. Spots of erased owners are left
 * out of it: they have a mode of their own.
 *
 * <p>The erased owners' spots (#841, {@link #reemitErasedOwnerBatch}): moderation-service closes the
 * moderation of an erased owner's spots in its own erasure, from the owners it keeps from
 * {@code ParkingSpotCreated} (its V20), but not that of a spot created before V20 whose case carries
 * no owner id (one an AI result or a report opened). For every spot the erasure sentinel owns, this
 * appends one {@code ParkingSpotReviewFailed} with reason {@code OWNER_ERASED}, the sentinel as owner
 * and the time the spot's history records its end (its {@code OWNER_ERASED} row, which the erasure
 * stamps from the spot's own last change), never the clock or the erasure time, under an event id of
 * its own. Never {@code ParkingSpotCreated}: gamification would pay the upload reward again.
 *
 * <p>Runs only through the opt-in {@code ReviewFailureReemissionRunner}, one batch per call and
 * per transaction.
 */
@Service
public class ReviewFailureReemissionApplicationService {

    private static final Logger log = LoggerFactory.getLogger(ReviewFailureReemissionApplicationService.class);

    private final ReviewFailureReemissionSource source;
    private final ParkingSpotRepository spots;
    private final OutboxEventAppender outbox;

    public ReviewFailureReemissionApplicationService(ReviewFailureReemissionSource source,
                                                     ParkingSpotRepository spots,
                                                     OutboxEventAppender outbox) {
        this.source = Objects.requireNonNull(source);
        this.spots = Objects.requireNonNull(spots);
        this.outbox = Objects.requireNonNull(outbox);
    }

    /**
     * Re-emits the failure of up to {@code batchSize} {@code REVIEW_FAILED} spots after
     * {@code afterId} ({@code null} for the first batch), in one transaction. A dry run appends
     * nothing and reports what an execution would do.
     */
    @Transactional
    public BatchResult reemitBatch(UUID afterId, int batchSize, boolean dryRun) {
        List<UUID> spotIds = source.findReviewFailedSpotsAfter(afterId, Math.max(1, batchSize));
        int emitted = 0;
        int alreadyInOutbox = 0;
        int withoutHistory = 0;
        int noLongerEligible = 0;
        for (UUID spotId : spotIds) {
            switch (reemit(spotId, dryRun)) {
                case EMITTED -> emitted++;
                case ALREADY_IN_OUTBOX -> alreadyInOutbox++;
                case WITHOUT_HISTORY -> withoutHistory++;
                case NO_LONGER_ELIGIBLE -> noLongerEligible++;
            }
        }
        UUID lastSpotId = spotIds.isEmpty() ? null : spotIds.get(spotIds.size() - 1);
        return new BatchResult(spotIds.size(), emitted, alreadyInOutbox, withoutHistory, noLongerEligible,
                lastSpotId);
    }

    /**
     * Re-emits the end of up to {@code batchSize} spots the erasure sentinel owns after
     * {@code afterId} ({@code null} for the first batch), in one transaction (#841): one
     * {@link ParkingSpotReviewFailedEvent#ownerErasedReemissionOf OWNER_ERASED event} per spot, for
     * moderation-service to close the cases the owner's erasure could not reach. A dry run appends
     * nothing and reports what an execution would do.
     */
    @Transactional
    public BatchResult reemitErasedOwnerBatch(UUID afterId, int batchSize, boolean dryRun) {
        List<UUID> spotIds = source.findErasedOwnerSpotsAfter(afterId, Math.max(1, batchSize));
        int emitted = 0;
        int alreadyInOutbox = 0;
        int withoutHistory = 0;
        int noLongerEligible = 0;
        for (UUID spotId : spotIds) {
            switch (reemitErasedOwnerSpot(spotId, dryRun)) {
                case EMITTED -> emitted++;
                case ALREADY_IN_OUTBOX -> alreadyInOutbox++;
                case WITHOUT_HISTORY -> withoutHistory++;
                case NO_LONGER_ELIGIBLE -> noLongerEligible++;
            }
        }
        UUID lastSpotId = spotIds.isEmpty() ? null : spotIds.get(spotIds.size() - 1);
        return new BatchResult(spotIds.size(), emitted, alreadyInOutbox, withoutHistory, noLongerEligible,
                lastSpotId);
    }

    /** {@code REVIEW_FAILED} spots of erased owners, which are not re-emitted. */
    @Transactional(readOnly = true)
    public long countReviewFailedSpotsOfErasedOwners() {
        return source.countReviewFailedSpotsOfErasedOwners();
    }

    private Outcome reemit(UUID spotId, boolean dryRun) {
        // Lock first, then look in the outbox: a second run that waited on this lock sees the
        // event the first run committed and skips the spot, instead of appending it again and
        // failing its whole batch on uq_outbox_events_event_id.
        if (!source.lockIfStillEligible(spotId)) {
            return Outcome.NO_LONGER_ELIGIBLE;
        }
        if (source.isInOutbox(ParkingSpotReviewFailedEvent.reemissionEventId(spotId))) {
            return Outcome.ALREADY_IN_OUTBOX;
        }
        Optional<ParkingSpot> spot = spots.findById(spotId);
        if (spot.isEmpty()) {
            return Outcome.NO_LONGER_ELIGIBLE;
        }
        Optional<ReviewFailure> failure = source.findLatestReviewFailure(spotId);
        if (failure.isEmpty()) {
            log.warn("Review failure re-emission skipped spotId={}: no REVIEW_FAILED status-history row "
                    + "with a previous status", spotId);
            return Outcome.WITHOUT_HISTORY;
        }
        if (!dryRun) {
            ReviewFailure recorded = failure.get();
            outbox.append(ParkingSpotReviewFailedEvent.reemissionOf(
                    spot.get(), recorded.previousStatus(), recorded.reason(), recorded.failedAt()));
        }
        return Outcome.EMITTED;
    }

    private Outcome reemitErasedOwnerSpot(UUID spotId, boolean dryRun) {
        // Lock first, then look in the outbox, as for #814.
        if (!source.lockIfStillErasedOwnerSpot(spotId)) {
            return Outcome.NO_LONGER_ELIGIBLE;
        }
        if (source.isInOutbox(ParkingSpotReviewFailedEvent.ownerErasedReemissionEventId(spotId))) {
            return Outcome.ALREADY_IN_OUTBOX;
        }
        Optional<ParkingSpot> spot = spots.findById(spotId);
        // The event names the spot's owner: it may only ever be the sentinel, never an erased user.
        if (spot.isEmpty() || !AccountErasureHandler.ERASED_USER_SENTINEL.equals(spot.get().ownerUserId())) {
            return Outcome.NO_LONGER_ELIGIBLE;
        }
        Optional<SpotEnd> end = source.findErasedOwnerSpotEnd(spotId);
        if (end.isEmpty()) {
            log.warn("Erased-owner spot re-emission skipped spotId={}: no status-history row records its end "
                    + "with a previous status", spotId);
            return Outcome.WITHOUT_HISTORY;
        }
        if (!dryRun) {
            outbox.append(ParkingSpotReviewFailedEvent.ownerErasedReemissionOf(
                    spot.get(), end.get().previousStatus(), end.get().endedAt()));
        }
        return Outcome.EMITTED;
    }

    private enum Outcome { EMITTED, ALREADY_IN_OUTBOX, WITHOUT_HISTORY, NO_LONGER_ELIGIBLE }

    /**
     * What one batch did. {@code emitted} counts the events appended, or in a dry run the ones
     * that would be. {@code lastSpotId} is where the next batch starts; {@code null} when the
     * batch was empty.
     */
    public record BatchResult(int scanned, int emitted, int alreadyInOutbox, int withoutHistory,
                              int noLongerEligible, UUID lastSpotId) {
    }
}
