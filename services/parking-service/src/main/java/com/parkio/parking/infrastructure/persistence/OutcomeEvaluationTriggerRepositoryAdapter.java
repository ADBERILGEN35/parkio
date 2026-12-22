package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.SpotRuleSettings;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import com.parkio.parking.infrastructure.persistence.entity.OutcomeEvaluationTriggerEntity;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeEvaluationTriggerJpaRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Component;

@Component
public class OutcomeEvaluationTriggerRepositoryAdapter implements OutcomeEvaluationTriggerPort {

    /** A cancel inside the undo window commits a little after the window's end. */
    static final Duration CLAIM_UNDO_COMMIT_MARGIN = Duration.ofMinutes(1);

    private final OutcomeEvaluationTriggerJpaRepository jpa;
    private final int maxAttempts;
    private final SpotRuleSettings rules;
    private final Clock clock;

    public OutcomeEvaluationTriggerRepositoryAdapter(
            OutcomeEvaluationTriggerJpaRepository jpa,
            @Value("${parkio.parking.outcome.max-processing-attempts:10}") int maxAttempts,
            SpotRuleSettings rules,
            Clock clock) {
        this.jpa = jpa;
        this.maxAttempts = maxAttempts;
        this.rules = rules;
        this.clock = clock;
    }

    @Override
    public void enqueue(OutcomeEvaluationTriggerRequest trigger) {
        try {
            jpa.save(new OutcomeEvaluationTriggerEntity(
                    UUID.nameUUIDFromBytes(("outcome-trigger|" + trigger.evaluationId()).getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                    trigger.evaluationId(),
                    trigger.parkingSpotId(),
                    trigger.triggerType().name(),
                    trigger.triggerReference(),
                    trigger.evidenceCutoffAt(),
                    false,
                    null,
                    0,
                    null,
                    null,
                    false,
                    trigger.createdAt()));
        } catch (DataIntegrityViolationException ex) {
            // Deterministic duplicate trigger append; safe no-op.
        }
    }

    @Override
    public List<UUID> findPendingTriggerIds(int limit) {
        Instant now = clock.instant();
        return jpa.findPendingIds(
                rules.claimUndoEnabled() ? now.minus(rules.claimUndoWindow()).minus(CLAIM_UNDO_COMMIT_MARGIN) : now,
                limit);
    }

    @Override
    public void withdrawClaim(UUID parkingSpotId, UUID triggerReference, Instant withdrawnAt) {
        jpa.withdrawClaim(parkingSpotId, triggerReference, withdrawnAt);
    }

    @Override
    public Optional<LockedTrigger> lockPending(UUID triggerId) {
        return jpa.lockPending(triggerId).map(entity -> new LockedTrigger(
                entity.getId(), readType(entity.getTriggerType()).map(type -> toRequest(entity, type))));
    }

    @Override
    public void markProcessed(UUID triggerId, Instant processedAt) {
        jpa.findById(triggerId).orElseThrow().markProcessed(processedAt);
    }

    @Override
    public boolean recordFailure(UUID triggerId, String failureStage, Instant failedAt) {
        Optional<OutcomeEvaluationTriggerEntity> pending = jpa.lockPending(triggerId);
        pending.ifPresent(entity -> entity.recordFailure(failureStage, failedAt, maxAttempts));
        return pending.map(OutcomeEvaluationTriggerEntity::isDeadLettered).orElse(false);
    }

    private static Optional<OutcomeEvaluationTrigger> readType(String name) {
        try {
            return Optional.of(OutcomeEvaluationTrigger.valueOf(name));
        } catch (IllegalArgumentException | NullPointerException ex) {
            return Optional.empty();
        }
    }

    private static OutcomeEvaluationTriggerRequest toRequest(
            OutcomeEvaluationTriggerEntity entity, OutcomeEvaluationTrigger type) {
        return new OutcomeEvaluationTriggerRequest(
                entity.getEvaluationId(),
                entity.getParkingSpotId(),
                type,
                entity.getTriggerReference(),
                entity.getEvidenceCutoffAt(),
                entity.getCreatedAt());
    }

}