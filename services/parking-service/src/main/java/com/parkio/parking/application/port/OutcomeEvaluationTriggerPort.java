package com.parkio.parking.application.port;

import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The queue of outcome evaluations. The job reads the ids of pending triggers, then handles each
 * one in a transaction of its own: {@link #lockPending} there, then {@link #markProcessed}; a
 * failure is counted with {@link #recordFailure} in another transaction.
 */
public interface OutcomeEvaluationTriggerPort {

    void enqueue(OutcomeEvaluationTriggerRequest trigger);

    /**
     * In the caller's transaction, which takes the claim back: the claim's trigger is not evaluated any more,
     * if it is still pending. An evaluation up to the claim would confirm the spot by a claim nobody made.
     *
     * @param triggerReference the claim's status history row
     */
    void withdrawClaim(UUID parkingSpotId, UUID triggerReference, Instant withdrawnAt);

    /**
     * Ids of the oldest pending triggers, at most {@code limit}. Locks nothing. A claim's trigger is left
     * out while the claim can still be taken back.
     */
    List<UUID> findPendingTriggerIds(int limit);

    /**
     * In the caller's transaction: locks the trigger if it is still pending and no other
     * transaction holds it. Empty when it is done, dead-lettered or being handled elsewhere.
     */
    Optional<LockedTrigger> lockPending(UUID triggerId);

    /** In the caller's transaction, after {@link #lockPending}. */
    void markProcessed(UUID triggerId, Instant processedAt);

    /**
     * In the caller's transaction: one more failure on the trigger, if it is still pending and no
     * other transaction holds it. Returns true when this failure dead-lettered it.
     */
    boolean recordFailure(UUID triggerId, String failureStage, Instant failedAt);

    /**
     * A locked trigger. {@code request} is empty when this build cannot read the trigger's type
     * (a newer build or a hand edit wrote it).
     */
    record LockedTrigger(UUID triggerId, Optional<OutcomeEvaluationTriggerRequest> request) {
    }

    static OutcomeEvaluationTriggerPort noop() {
        return new OutcomeEvaluationTriggerPort() {
            @Override
            public void enqueue(OutcomeEvaluationTriggerRequest trigger) {}

            @Override
            public void withdrawClaim(UUID parkingSpotId, UUID triggerReference, Instant withdrawnAt) {}

            @Override
            public List<UUID> findPendingTriggerIds(int limit) {
                return List.of();
            }

            @Override
            public Optional<LockedTrigger> lockPending(UUID triggerId) {
                return Optional.empty();
            }

            @Override
            public void markProcessed(UUID triggerId, Instant processedAt) {}

            @Override
            public boolean recordFailure(UUID triggerId, String failureStage, Instant failedAt) {
                return false;
            }
        };
    }
}