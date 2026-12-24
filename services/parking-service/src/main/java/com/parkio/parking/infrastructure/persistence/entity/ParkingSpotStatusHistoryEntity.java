package com.parkio.parking.infrastructure.persistence.entity;

import com.parkio.parking.domain.ParkingSpotStatus;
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

/** JPA mapping for {@code parking_spot_status_history}. */
@Entity
@Table(name = "parking_spot_status_history")
public class ParkingSpotStatusHistoryEntity implements Persistable<UUID> {

    /** Rows are appended with an id chosen here: new until persisted or loaded. */
    @Transient
    private boolean newRow = true;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "spot_id", nullable = false, updatable = false)
    private UUID spotId;

    @Enumerated(EnumType.STRING)
    @Column(name = "previous_status", updatable = false)
    private ParkingSpotStatus previousStatus;

    @Enumerated(EnumType.STRING)
    @Column(name = "new_status", nullable = false, updatable = false)
    private ParkingSpotStatus newStatus;

    @Column(name = "reason", nullable = false, updatable = false)
    private String reason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ParkingSpotStatusHistoryEntity() {
        // for JPA
    }

    public ParkingSpotStatusHistoryEntity(UUID id, UUID spotId, ParkingSpotStatus previousStatus,
                                          ParkingSpotStatus newStatus, String reason, Instant createdAt) {
        this.id = id;
        this.spotId = spotId;
        this.previousStatus = previousStatus;
        this.newStatus = newStatus;
        this.reason = reason;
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

    public ParkingSpotStatus getPreviousStatus() {
        return previousStatus;
    }

    public ParkingSpotStatus getNewStatus() {
        return newStatus;
    }

    public String getReason() {
        return reason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
