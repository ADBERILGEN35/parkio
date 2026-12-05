package com.parkio.moderation.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code media_spot_links}: the spot a media object belongs to (#821). */
@Entity
@Table(name = "media_spot_links")
public class MediaSpotLinkEntity {

    @Id
    @Column(name = "media_id", nullable = false, updatable = false)
    private UUID mediaId;

    @Column(name = "parking_spot_id", nullable = false, updatable = false)
    private UUID parkingSpotId;

    @Column(name = "linked_at", nullable = false, updatable = false)
    private Instant linkedAt;

    protected MediaSpotLinkEntity() {
        // for JPA
    }

    public UUID getMediaId() {
        return mediaId;
    }

    public UUID getParkingSpotId() {
        return parkingSpotId;
    }

    public Instant getLinkedAt() {
        return linkedAt;
    }
}
