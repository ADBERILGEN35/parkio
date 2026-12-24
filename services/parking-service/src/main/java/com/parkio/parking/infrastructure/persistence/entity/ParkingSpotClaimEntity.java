package com.parkio.parking.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code parking_spot_claims}; the id is that of the claim's parking record. */
@Entity
@Table(name = "parking_spot_claims")
public class ParkingSpotClaimEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "spot_id", nullable = false, updatable = false)
    private UUID spotId;

    @Column(name = "claimed_at", nullable = false, updatable = false)
    private Instant claimedAt;

    @Column(name = "given_back_at")
    private Instant givenBackAt;

    protected ParkingSpotClaimEntity() {
        // for JPA
    }

    public ParkingSpotClaimEntity(UUID id, UUID userId, UUID spotId, Instant claimedAt) {
        this.id = id;
        this.userId = userId;
        this.spotId = spotId;
        this.claimedAt = claimedAt;
    }
}
