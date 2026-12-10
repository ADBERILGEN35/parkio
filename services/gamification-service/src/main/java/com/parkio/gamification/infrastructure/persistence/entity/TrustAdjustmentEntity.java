package com.parkio.gamification.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code trust_adjustments} (the immutable trust ledger). */
@Entity
@Table(name = "trust_adjustments")
public class TrustAdjustmentEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "idempotency_key", nullable = false, updatable = false, unique = true, length = 200)
    private String idempotencyKey;

    @Column(name = "rule_key", nullable = false, updatable = false, length = 64)
    private String ruleKey;

    @Column(name = "delta_applied", nullable = false, updatable = false)
    private int deltaApplied;

    @Column(name = "related_event_id", updatable = false)
    private UUID relatedEventId;

    @Column(name = "related_case_id", updatable = false)
    private UUID relatedCaseId;

    @Column(name = "related_spot_id", updatable = false)
    private UUID relatedSpotId;

    @Column(name = "reverses_adjustment_id", updatable = false)
    private UUID reversesAdjustmentId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected TrustAdjustmentEntity() {
        // for JPA
    }

    public TrustAdjustmentEntity(UUID id, UUID userId, String idempotencyKey, String ruleKey, int deltaApplied,
                                 UUID relatedEventId, UUID relatedCaseId, UUID relatedSpotId,
                                 UUID reversesAdjustmentId, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.idempotencyKey = idempotencyKey;
        this.ruleKey = ruleKey;
        this.deltaApplied = deltaApplied;
        this.relatedEventId = relatedEventId;
        this.relatedCaseId = relatedCaseId;
        this.relatedSpotId = relatedSpotId;
        this.reversesAdjustmentId = reversesAdjustmentId;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getIdempotencyKey() {
        return idempotencyKey;
    }

    public String getRuleKey() {
        return ruleKey;
    }

    public int getDeltaApplied() {
        return deltaApplied;
    }

    public UUID getRelatedEventId() {
        return relatedEventId;
    }

    public UUID getRelatedCaseId() {
        return relatedCaseId;
    }

    public UUID getRelatedSpotId() {
        return relatedSpotId;
    }

    public UUID getReversesAdjustmentId() {
        return reversesAdjustmentId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
