package com.parkio.gamification.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "leaderboard_exclusions")
public class LeaderboardExclusionEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "suspended", nullable = false)
    private boolean suspended;

    @Column(name = "changed_at", nullable = false)
    private Instant changedAt;

    protected LeaderboardExclusionEntity() {
    }

    public LeaderboardExclusionEntity(UUID userId, boolean suspended, Instant changedAt) {
        this.userId = userId;
        this.suspended = suspended;
        this.changedAt = changedAt;
    }

    public UUID getUserId() {
        return userId;
    }

    public boolean isSuspended() {
        return suspended;
    }

    public Instant getChangedAt() {
        return changedAt;
    }

    public void change(boolean suspended, Instant changedAt) {
        this.suspended = suspended;
        this.changedAt = changedAt;
    }
}
