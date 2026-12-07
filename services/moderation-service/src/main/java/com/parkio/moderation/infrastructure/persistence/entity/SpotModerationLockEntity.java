package com.parkio.moderation.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code spot_moderation_locks}: the row a spot's moderation locks (#814). */
@Entity
@Table(name = "spot_moderation_locks")
public class SpotModerationLockEntity {

    @Id
    @Column(name = "parking_spot_id", nullable = false, updatable = false)
    private UUID parkingSpotId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected SpotModerationLockEntity() {
        // for JPA
    }

    public UUID getParkingSpotId() {
        return parkingSpotId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
