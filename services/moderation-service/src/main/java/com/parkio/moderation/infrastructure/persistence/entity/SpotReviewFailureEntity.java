package com.parkio.moderation.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code spot_review_failures}: spots whose review ended in parking-service (#814). */
@Entity
@Table(name = "spot_review_failures")
public class SpotReviewFailureEntity {

    @Id
    @Column(name = "parking_spot_id", nullable = false, updatable = false)
    private UUID parkingSpotId;

    @Column(name = "reason", nullable = false, updatable = false, length = 64)
    private String reason;

    @Column(name = "failed_at", nullable = false, updatable = false)
    private Instant failedAt;

    @Column(name = "recorded_at", nullable = false, updatable = false)
    private Instant recordedAt;

    protected SpotReviewFailureEntity() {
        // for JPA
    }

    public UUID getParkingSpotId() {
        return parkingSpotId;
    }

    public String getReason() {
        return reason;
    }

    public Instant getFailedAt() {
        return failedAt;
    }

    public Instant getRecordedAt() {
        return recordedAt;
    }
}
