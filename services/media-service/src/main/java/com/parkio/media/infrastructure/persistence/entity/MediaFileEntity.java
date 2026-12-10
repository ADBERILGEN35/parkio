package com.parkio.media.infrastructure.persistence.entity;

import com.parkio.media.domain.MediaStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.Instant;
import java.util.UUID;

/** JPA mapping for {@code media_files}. A persistence detail, not the domain. */
@Entity
@Table(name = "media_files")
public class MediaFileEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "owner_user_id", nullable = false, updatable = false)
    private UUID ownerUserId;

    @Column(name = "bucket_name", nullable = false, updatable = false)
    private String bucketName;

    @Column(name = "object_key", nullable = false, updatable = false)
    private String objectKey;

    /** Null for media stored without a small copy; the original then serves both. */
    @Column(name = "small_object_key", updatable = false)
    private String smallObjectKey;

    @Column(name = "content_type", nullable = false, updatable = false)
    private String contentType;

    @Column(name = "file_size", nullable = false, updatable = false)
    private long fileSize;

    @Column(name = "checksum", nullable = false, updatable = false)
    private String checksum;

    @Column(name = "perceptual_hash")
    private String perceptualHash;

    @Column(name = "claimed_region_x")
    private Double claimedRegionX;

    @Column(name = "claimed_region_y")
    private Double claimedRegionY;

    @Column(name = "claimed_region_width")
    private Double claimedRegionWidth;

    @Column(name = "claimed_region_height")
    private Double claimedRegionHeight;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    private MediaStatus status;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    @Version
    @Column(name = "version", nullable = false)
    private Long version;

    /**
     * Spot that uses the photo. Written only by the spot-event consumer and the clean-up with their own
     * statements, never by an entity save, so a save with an older copy of the row cannot undo it.
     */
    @Column(name = "attached_spot_id", insertable = false, updatable = false)
    private UUID attachedSpotId;

    // Mapped so the schema the context tests generate has them; read and written only with SQL.
    @Column(name = "attached_at", insertable = false, updatable = false)
    private Instant attachedAt;

    @Column(name = "released_at", insertable = false, updatable = false)
    private Instant releasedAt;

    @Column(name = "unattached_expired_at", insertable = false, updatable = false)
    private Instant unattachedExpiredAt;

    @Column(name = "unattached_removal_started_at", insertable = false, updatable = false)
    private Instant unattachedRemovalStartedAt;

    protected MediaFileEntity() {
        // for JPA
    }

    public MediaFileEntity(UUID id,
                           UUID ownerUserId,
                           String bucketName,
                           String objectKey,
                           String smallObjectKey,
                           String contentType,
                           long fileSize,
                           String checksum,
                           String perceptualHash,
                           Double claimedRegionX,
                           Double claimedRegionY,
                           Double claimedRegionWidth,
                           Double claimedRegionHeight,
                           MediaStatus status,
                           Instant createdAt,
                           Instant updatedAt,
                           Instant deletedAt,
                           Long version) {
        this.id = id;
        this.ownerUserId = ownerUserId;
        this.bucketName = bucketName;
        this.objectKey = objectKey;
        this.smallObjectKey = smallObjectKey;
        this.contentType = contentType;
        this.fileSize = fileSize;
        this.checksum = checksum;
        this.perceptualHash = perceptualHash;
        this.claimedRegionX = claimedRegionX;
        this.claimedRegionY = claimedRegionY;
        this.claimedRegionWidth = claimedRegionWidth;
        this.claimedRegionHeight = claimedRegionHeight;
        this.status = status;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
        this.deletedAt = deletedAt;
        this.version = version;
    }

    /** Carries the attachment read with the row along; a save never writes it. */
    public MediaFileEntity withAttachedSpotId(UUID attachedSpotId) {
        this.attachedSpotId = attachedSpotId;
        return this;
    }

    public UUID getId() {
        return id;
    }

    public UUID getOwnerUserId() {
        return ownerUserId;
    }

    public String getBucketName() {
        return bucketName;
    }

    public String getObjectKey() {
        return objectKey;
    }

    public String getSmallObjectKey() {
        return smallObjectKey;
    }

    public String getContentType() {
        return contentType;
    }

    public long getFileSize() {
        return fileSize;
    }

    public String getChecksum() {
        return checksum;
    }

    public String getPerceptualHash() {
        return perceptualHash;
    }

    public Double getClaimedRegionX() {
        return claimedRegionX;
    }

    public Double getClaimedRegionY() {
        return claimedRegionY;
    }

    public Double getClaimedRegionWidth() {
        return claimedRegionWidth;
    }

    public Double getClaimedRegionHeight() {
        return claimedRegionHeight;
    }

    public MediaStatus getStatus() {
        return status;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public Instant getDeletedAt() {
        return deletedAt;
    }

    public Long getVersion() {
        return version;
    }

    public UUID getAttachedSpotId() {
        return attachedSpotId;
    }
}
