package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import com.parkio.parking.infrastructure.persistence.entity.OutcomeEvaluationTriggerEntity;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeEvaluationTriggerJpaRepository;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Component;

@Component
public class OutcomeEvaluationTriggerRepositoryAdapter implements OutcomeEvaluationTriggerPort {

    /** {@code last_failure_stage} of a trigger whose type this build cannot read. */
    static final String UNREADABLE_TRIGGER = "UNREADABLE_TRIGGER";

    private static final Logger log = LoggerFactory.getLogger(OutcomeEvaluationTriggerRepositoryAdapter.class);

    private final OutcomeEvaluationTriggerJpaRepository jpa;
    private final int maxAttempts;
    private final Clock clock;

    public OutcomeEvaluationTriggerRepositoryAdapter(
            OutcomeEvaluationTriggerJpaRepository jpa,
            @Value("${parkio.parking.outcome.max-processing-attempts:10}") int maxAttempts,
            Clock clock) {
        this.jpa = jpa;
        this.maxAttempts = maxAttempts;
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
    public List<OutcomeEvaluationTriggerRequest> claimPendingBatch(int limit) {
        List<OutcomeEvaluationTriggerRequest> readable = new ArrayList<>();
        for (OutcomeEvaluationTriggerEntity entity : jpa.claimPendingBatch(limit)) {
            Optional<OutcomeEvaluationTrigger> type = readType(entity.getTriggerType());
            if (type.isPresent()) {
                readable.add(toRequest(entity, type.get()));
            } else {
                // Counted on the claimed row, in the claiming transaction: a newer build or a
                // repair can still process it before it is dead-lettered, and it cannot hold
                // up the rest of the batch.
                log.warn("Outcome trigger skipped: unknown trigger type, evaluationId={}", entity.getEvaluationId());
                entity.recordFailure(UNREADABLE_TRIGGER, clock.instant(), maxAttempts);
            }
        }
        return readable;
    }

    private static Optional<OutcomeEvaluationTrigger> readType(String name) {
        try {
            return Optional.of(OutcomeEvaluationTrigger.valueOf(name));
        } catch (IllegalArgumentException | NullPointerException ex) {
            return Optional.empty();
        }
    }

    @Override
    public void markProcessed(OutcomeEvaluationTriggerRequest trigger, Instant processedAt) {
        OutcomeEvaluationTriggerEntity entity = jpa.findById(triggerEntityId(trigger.evaluationId())).orElseThrow();
        entity.markProcessed(processedAt);
    }

    @Override
    public void recordFailure(OutcomeEvaluationTriggerRequest trigger, String failureStage, Instant failedAt) {
        OutcomeEvaluationTriggerEntity entity = jpa.findById(triggerEntityId(trigger.evaluationId())).orElseThrow();
        entity.recordFailure(failureStage, failedAt, maxAttempts);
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

    private UUID triggerEntityId(UUID evaluationId) {
        return UUID.nameUUIDFromBytes(("outcome-trigger|" + evaluationId).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }
}