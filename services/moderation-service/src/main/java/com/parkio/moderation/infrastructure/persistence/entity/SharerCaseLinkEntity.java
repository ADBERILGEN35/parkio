package com.parkio.moderation.infrastructure.persistence.entity;

import com.parkio.moderation.domain.ModerationReason;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code sharer_case_links} (append-only, PG-18). */
@Entity
@Table(name = "sharer_case_links")
public class SharerCaseLinkEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "case_id", nullable = false, updatable = false)
    private UUID caseId;

    @Column(name = "origin_case_id", updatable = false)
    private UUID originCaseId;

    @Column(name = "parking_spot_id", nullable = false, updatable = false)
    private UUID parkingSpotId;

    @Enumerated(EnumType.STRING)
    @Column(name = "reason", nullable = false, updatable = false, length = 32)
    private ModerationReason reason;

    @Column(name = "opened_by", nullable = false, updatable = false)
    private UUID openedBy;

    @Column(name = "opened_case", nullable = false, updatable = false)
    private boolean openedCase;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected SharerCaseLinkEntity() {
        // for JPA
    }

    public SharerCaseLinkEntity(UUID id, UUID caseId, UUID originCaseId, UUID parkingSpotId, ModerationReason reason,
                                UUID openedBy, boolean openedCase, Instant createdAt) {
        this.id = id;
        this.caseId = caseId;
        this.originCaseId = originCaseId;
        this.parkingSpotId = parkingSpotId;
        this.reason = reason;
        this.openedBy = openedBy;
        this.openedCase = openedCase;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getCaseId() {
        return caseId;
    }

    public UUID getOriginCaseId() {
        return originCaseId;
    }

    public UUID getParkingSpotId() {
        return parkingSpotId;
    }

    public ModerationReason getReason() {
        return reason;
    }

    public UUID getOpenedBy() {
        return openedBy;
    }

    public boolean isOpenedCase() {
        return openedCase;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
