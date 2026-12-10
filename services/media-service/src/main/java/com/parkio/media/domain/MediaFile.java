package com.parkio.media.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * Aggregate root for an uploaded media file. Owns upload metadata, the storage
 * object key, checksum (for duplicate detection) and lifecycle status. References
 * the uploading user only by {@code ownerUserId} — no cross-service link
 * (ai-context/03). Pure domain: no framework, JPA, storage or HTTP dependencies.
 *
 * <p>No access URL is ever persisted: signed GET URLs are short-lived and generated
 * per authorized request by the application layer (ai-context/07).
 */
public final class MediaFile {

    private final UUID id;
    private final UUID ownerUserId;
    private final String bucketName;
    private final String objectKey;
    private final String smallObjectKey;
    private final String contentType;
    private final long fileSize;
    private final String checksum;
    private final String perceptualHash;
    private ClaimedRegion claimedRegion;
    private MediaStatus status;
    private final Instant createdAt;
    private Instant updatedAt;
    private Instant deletedAt;
    private final Long version;
    /** Spot that uses the photo, as learned from parking-service's events; null when none is known. */
    private final UUID attachedSpotId;

    public MediaFile(UUID id,
                     UUID ownerUserId,
                     String bucketName,
                     String objectKey,
                     String contentType,
                     long fileSize,
                     String checksum,
                     String perceptualHash,
                     ClaimedRegion claimedRegion,
                     MediaStatus status,
                     Instant createdAt,
                     Instant updatedAt,
                     Instant deletedAt,
                     Long version) {
        this(id, ownerUserId, bucketName, objectKey, null, contentType, fileSize, checksum, perceptualHash,
                claimedRegion, status, createdAt, updatedAt, deletedAt, version);
    }

    /** {@code smallObjectKey} is null for media stored before small copies were made, or too small for one. */
    public MediaFile(UUID id,
                     UUID ownerUserId,
                     String bucketName,
                     String objectKey,
                     String smallObjectKey,
                     String contentType,
                     long fileSize,
                     String checksum,
                     String perceptualHash,
                     ClaimedRegion claimedRegion,
                     MediaStatus status,
                     Instant createdAt,
                     Instant updatedAt,
                     Instant deletedAt,
                     Long version) {
        this(id, ownerUserId, bucketName, objectKey, smallObjectKey, contentType, fileSize, checksum,
                perceptualHash, claimedRegion, status, createdAt, updatedAt, deletedAt, version, null);
    }

    /** As above, with the spot that uses the photo ({@code null}: none known). */
    public MediaFile(UUID id,
                     UUID ownerUserId,
                     String bucketName,
                     String objectKey,
                     String smallObjectKey,
                     String contentType,
                     long fileSize,
                     String checksum,
                     String perceptualHash,
                     ClaimedRegion claimedRegion,
                     MediaStatus status,
                     Instant createdAt,
                     Instant updatedAt,
                     Instant deletedAt,
                     Long version,
                     UUID attachedSpotId) {
        this.id = Objects.requireNonNull(id, "id");
        this.ownerUserId = Objects.requireNonNull(ownerUserId, "ownerUserId");
        this.bucketName = Objects.requireNonNull(bucketName, "bucketName");
        this.objectKey = Objects.requireNonNull(objectKey, "objectKey");
        this.smallObjectKey = smallObjectKey;
        this.contentType = Objects.requireNonNull(contentType, "contentType");
        if (fileSize <= 0) {
            throw new IllegalArgumentException("fileSize must be positive");
        }
        this.fileSize = fileSize;
        this.checksum = Objects.requireNonNull(checksum, "checksum");
        this.perceptualHash = perceptualHash;
        this.claimedRegion = claimedRegion;
        this.status = Objects.requireNonNull(status, "status");
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.updatedAt = Objects.requireNonNull(updatedAt, "updatedAt");
        this.deletedAt = deletedAt;
        this.version = version;
        this.attachedSpotId = attachedSpotId;
    }

    /** Creates a freshly-stored media file in {@link MediaStatus#PENDING_SCAN}. */
    public static MediaFile create(UUID ownerUserId,
                                   String bucketName,
                                   String objectKey,
                                   String contentType,
                                   long fileSize,
                                   String checksum,
                                   String perceptualHash,
                                   ClaimedRegion claimedRegion,
                                   Instant now) {
        return create(ownerUserId, bucketName, objectKey, null, contentType, fileSize, checksum,
                perceptualHash, claimedRegion, now);
    }

    public static MediaFile create(UUID ownerUserId,
                                   String bucketName,
                                   String objectKey,
                                   String smallObjectKey,
                                   String contentType,
                                   long fileSize,
                                   String checksum,
                                   String perceptualHash,
                                   ClaimedRegion claimedRegion,
                                   Instant now) {
        return new MediaFile(UUID.randomUUID(), ownerUserId, bucketName, objectKey, smallObjectKey,
                contentType, fileSize, checksum, perceptualHash, claimedRegion,
                MediaStatus.PENDING_SCAN, now, now, null, null);
    }

    /** Creates a freshly-stored media file without a claimed region. */
    public static MediaFile create(UUID ownerUserId,
                                   String bucketName,
                                   String objectKey,
                                   String contentType,
                                   long fileSize,
                                   String checksum,
                                   String perceptualHash,
                                   Instant now) {
        return create(ownerUserId, bucketName, objectKey, contentType, fileSize,
                checksum, perceptualHash, null, now);
    }

    /**
     * Marks the file as having passed all upload checks <em>including</em> the malware
     * scan, making it servable. Only a {@link MediaStatus#PENDING_SCAN} file can become
     * READY.
     */
    public void markReady(Instant now) {
        if (status != MediaStatus.PENDING_SCAN) {
            throw new IllegalStateException("Only PENDING_SCAN media can become READY, was " + status);
        }
        this.status = MediaStatus.READY;
        this.updatedAt = now;
    }

    /** Soft-deletes the file: hidden from serving, metadata retained for audit. */
    public void softDelete(Instant now) {
        if (status == MediaStatus.DELETED) {
            return;
        }
        this.status = MediaStatus.DELETED;
        this.deletedAt = now;
        this.updatedAt = now;
    }

    /** Sets or replaces the uploader's claimed parking region annotation. */
    public void setClaimedRegion(ClaimedRegion region, Instant now) {
        this.claimedRegion = Objects.requireNonNull(region, "claimedRegion");
        this.updatedAt = Objects.requireNonNull(now, "now");
    }

    public boolean isDeleted() {
        return status == MediaStatus.DELETED;
    }

    /** True only when the media has passed every check (incl. the malware scan) and is servable. */
    public boolean isReady() {
        return status == MediaStatus.READY;
    }

    public boolean isOwnedBy(UUID userId) {
        return ownerUserId.equals(userId);
    }

    public UUID id() {
        return id;
    }

    public UUID ownerUserId() {
        return ownerUserId;
    }

    public String bucketName() {
        return bucketName;
    }

    public String objectKey() {
        return objectKey;
    }

    /** Key of the small copy, if one was stored; see {@link #objectKey()} otherwise. */
    public String smallObjectKey() {
        return smallObjectKey;
    }

    public String contentType() {
        return contentType;
    }

    public long fileSize() {
        return fileSize;
    }

    public String checksum() {
        return checksum;
    }

    public String perceptualHash() {
        return perceptualHash;
    }

    public ClaimedRegion claimedRegion() {
        return claimedRegion;
    }

    public MediaStatus status() {
        return status;
    }

    public Instant createdAt() {
        return createdAt;
    }

    public Instant updatedAt() {
        return updatedAt;
    }

    public Instant deletedAt() {
        return deletedAt;
    }

    public Long version() {
        return version;
    }

    /** Spot that uses the photo, as far as this service knows; null when none is known. */
    public UUID attachedSpotId() {
        return attachedSpotId;
    }

    /** Whether a spot is known to use the photo. Unknown is not "unused": ask parking-service. */
    public boolean isAttached() {
        return attachedSpotId != null;
    }
}
