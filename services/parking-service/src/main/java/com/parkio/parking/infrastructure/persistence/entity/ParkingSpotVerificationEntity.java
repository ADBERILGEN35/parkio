package com.parkio.parking.infrastructure.persistence.entity;

import com.parkio.parking.domain.VerificationResult;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.domain.Persistable;

/** JPA mapping for {@code parking_spot_verifications}. */
@Entity
@Table(name = "parking_spot_verifications")
public class ParkingSpotVerificationEntity implements Persistable<UUID> {

    /** Rows are appended with an id chosen here: new until persisted or loaded. */
    @Transient
    private boolean newRow = true;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "spot_id", nullable = false, updatable = false)
    private UUID spotId;

    @Column(name = "verifier_user_id", nullable = false, updatable = false)
    private UUID verifierUserId;

    @Enumerated(EnumType.STRING)
    @Column(name = "result", nullable = false, updatable = false)
    private VerificationResult result;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ParkingSpotVerificationEntity() {
        // for JPA
    }

    public ParkingSpotVerificationEntity(UUID id, UUID spotId, UUID verifierUserId,
                                         VerificationResult result, Instant createdAt) {
        this.id = id;
        this.spotId = spotId;
        this.verifierUserId = verifierUserId;
        this.result = result;
        this.createdAt = createdAt;
    }

    @Override
    public UUID getId() {
        return id;
    }

    @Override
    public boolean isNew() {
        return newRow;
    }

    @PostLoad
    @PostPersist
    void markPersisted() {
        newRow = false;
    }

    public UUID getSpotId() {
        return spotId;
    }

    public UUID getVerifierUserId() {
        return verifierUserId;
    }

    public VerificationResult getResult() {
        return result;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
