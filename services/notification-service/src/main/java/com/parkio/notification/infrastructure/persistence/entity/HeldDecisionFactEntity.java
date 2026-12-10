package com.parkio.notification.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code held_decision_facts} (C16, V22): facts of a decision whose notice is not there yet. */
@Entity
@Table(name = "held_decision_facts")
public class HeldDecisionFactEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "decision_id", nullable = false, updatable = false)
    private UUID decisionId;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /** The facts as a JSON object of strings, like {@code notifications.metadata}. */
    @Column(name = "facts", nullable = false, updatable = false)
    private String facts;

    @Column(name = "held_at", nullable = false, updatable = false)
    private Instant heldAt;

    protected HeldDecisionFactEntity() {
        // for JPA
    }

    public HeldDecisionFactEntity(UUID id, UUID decisionId, UUID userId, String facts, Instant heldAt) {
        this.id = id;
        this.decisionId = decisionId;
        this.userId = userId;
        this.facts = facts;
        this.heldAt = heldAt;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getFacts() {
        return facts;
    }
}
