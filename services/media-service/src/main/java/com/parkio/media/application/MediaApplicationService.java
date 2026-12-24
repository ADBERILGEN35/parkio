package com.parkio.media.application;

import com.parkio.media.application.command.SetClaimedRegionCommand;
import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.port.MediaFileRepository;
import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.ObjectWriteLedger;
import com.parkio.media.application.port.ImageDecodeLimitException;
import com.parkio.media.application.port.ImageNormalizationException;
import com.parkio.media.application.port.ImageNormalizer;
import com.parkio.media.application.port.ImageTooSmallException;
import com.parkio.media.application.port.MediaScanner;
import com.parkio.media.application.port.MediaScannerUnavailableException;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.MediaValidationResultRepository;
import com.parkio.media.application.port.OutboxEventAppender;
import com.parkio.media.application.result.MediaAccessUrl;
import com.parkio.media.application.result.MediaBinaryContent;
import com.parkio.media.application.result.MediaUploadResult;
import com.parkio.media.domain.ClaimedRegion;
import com.parkio.media.domain.MediaFile;
import com.parkio.media.domain.MediaStatus;
import com.parkio.media.domain.MediaValidationOutcome;
import com.parkio.media.domain.MediaValidationResult;
import com.parkio.media.domain.MediaValidationType;
import com.parkio.media.domain.event.MediaRejectedEvent;
import com.parkio.media.domain.event.MediaUploadedEvent;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import com.parkio.media.shared.Checksums;
import com.parkio.media.shared.ImageContentTypeDetector;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Media use cases: validated upload (size / mime / duplicate), authorized metadata
 * and validation-result reads, short-lived access-URL generation, and
 * ownership-checked soft delete. Depends only on domain types and ports; storage,
 * JPA and Kafka concerns sit behind the ports in infrastructure (ai-context/01).
 * This service owns media metadata only — never parking or AI-validation logic
 * (ai-context/03).
 *
 * <p><b>Access model:</b> media-service has no local knowledge of parking-spot
 * visibility, so reads are restricted to the owner (or a moderator/admin). An
 * unauthorized read is answered as NOT_FOUND so media ids cannot be enumerated;
 * the owner writes (claimed region, delete) answer anyone but the owner the same
 * way. Public spot-photo viewing for non-owners must be mediated by parking-service
 * later (documented limitation).
 */
@Service
@Transactional
public class MediaApplicationService {

    private static final Logger log = LoggerFactory.getLogger(MediaApplicationService.class);

    private static final Map<String, String> EXTENSION_BY_CONTENT_TYPE = Map.of(
            "image/jpeg", ".jpg",
            "image/png", ".png");

    private final MediaFileRepository mediaFiles;
    private final MediaValidationResultRepository validationResults;
    private final MediaStoragePort storage;
    private final ImageNormalizer imageNormalizer;
    private final MediaScanner scanner;
    private final OutboxEventAppender outbox;
    private final MediaRejectionRecorder rejectionRecorder;
    private final MediaUploadConstraints constraints;
    private final MediaAccessUrlPolicy accessUrlPolicy;
    private final MediaOwnerFence ownerFence;
    private final ObjectWriteLedger objectWrites;
    private final Clock clock;
    private final Counter orphanCleanupAttempts;
    private final Counter orphanCleanupFailures;

    public MediaApplicationService(MediaFileRepository mediaFiles,
                                   MediaValidationResultRepository validationResults,
                                   MediaStoragePort storage,
                                   ImageNormalizer imageNormalizer,
                                   MediaScanner scanner,
                                   OutboxEventAppender outbox,
                                   MediaRejectionRecorder rejectionRecorder,
                                   MediaUploadConstraints constraints,
                                   MediaAccessUrlPolicy accessUrlPolicy,
                                   MediaOwnerFence ownerFence,
                                   ObjectWriteLedger objectWrites,
                                   Clock clock,
                                   MeterRegistry meterRegistry) {
        this.mediaFiles = mediaFiles;
        this.validationResults = validationResults;
        this.storage = storage;
        this.imageNormalizer = imageNormalizer;
        this.scanner = scanner;
        this.outbox = outbox;
        this.rejectionRecorder = rejectionRecorder;
        this.constraints = constraints;
        this.accessUrlPolicy = accessUrlPolicy;
        this.ownerFence = ownerFence;
        this.objectWrites = objectWrites;
        this.clock = clock;
        this.orphanCleanupAttempts = Counter.builder("parkio.media.upload.orphan_cleanup_attempts")
                .description("Upload-stored objects removed after downstream DB/outbox transaction failure")
                .register(meterRegistry);
        this.orphanCleanupFailures = Counter.builder("parkio.media.upload.orphan_cleanup_failures")
                .description("Upload-stored object cleanup attempts that failed")
                .register(meterRegistry);
    }

    /**
     * Validates the upload (non-empty, allowed mime, magic-byte match, within size
     * limit), <b>scans the bytes for malware</b>, then stores them
     * under a generated key and persists metadata, validation results and a
     * {@code MediaUploaded} outbox event in one transaction. The media becomes
     * {@link MediaStatus#READY} (servable) only after a clean scan. A file the owner
     * already has is not stored again: the upload is answered with that file.
     *
     * <p>The scan runs <em>before</em> anything is stored, so infected or unscanned
     * bytes never reach object storage. An infected scan records a {@code MediaRejected}
     * event and throws {@link MediaErrorCode#MEDIA_INFECTED} (422); a scan that cannot
     * be completed throws {@link MediaErrorCode#MEDIA_SCAN_UNAVAILABLE} (503) — the
     * upload fails closed and no media row is created. Other validation failures record
     * a {@code MediaRejected} event and throw as before.
     *
     * <p>Account erasure (U05): before anything else the upload joins its owner's erasure
     * fence, which it holds through the object write until its transaction ends; an owner whose
     * erasure tombstone exists is refused with {@link MediaErrorCode#ACCOUNT_ERASED} (403). The
     * PUT is recorded in the object write ledger before it is sent: a PUT whose outcome stays
     * unknown can still be applied after the transaction ended, and an erasure of the owner waits
     * until that write is accounted for.
     */
    public MediaUploadResult upload(UploadMediaCommand command) {
        UUID ownerUserId = command.ownerUserId();
        byte[] content = command.content();
        String contentType = command.contentType();
        // Before anything is recorded or stored: the owner's fence is held until this transaction
        // ends, so an erasure waits for this upload, and an erased owner's upload stores nothing.
        requireWritableOwner(ownerUserId);

        if (content == null || content.length == 0) {
            reject(ownerUserId, MediaValidationType.FILE_SIZE, "Empty file", null);
            throw new MediaException(MediaErrorCode.EMPTY_FILE, "Uploaded file is empty.");
        }
        if (!constraints.allows(contentType)) {
            reject(ownerUserId, MediaValidationType.MIME_TYPE, "Unsupported content type: " + contentType, null);
            throw new MediaException(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE,
                    "Unsupported content type: " + contentType);
        }
        if (constraints.exceedsMaxSize(content.length)) {
            reject(ownerUserId, MediaValidationType.FILE_SIZE, "File exceeds maximum size", null);
            throw new MediaException(MediaErrorCode.FILE_TOO_LARGE, "Uploaded file exceeds the maximum size.");
        }

        // Don't trust the declared header: confirm the bytes really are the claimed
        // image type. A missing or conflicting detection is rejected. (Deep
        // image-safety and parking-relevance checks remain advisory, in other services.)
        String detectedType = ImageContentTypeDetector.detect(content).orElse(null);
        if (!contentType.equals(detectedType)) {
            reject(ownerUserId, MediaValidationType.MIME_TYPE,
                    "Declared content type " + contentType + " does not match detected " + detectedType, null);
            throw new MediaException(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE,
                    "File content does not match the declared image type.");
        }

        // Malware scan BEFORE storing: infected/unscanned bytes never reach storage.
        // Fail-closed — a scan that cannot run rejects the upload (no media becomes READY).
        MediaScanner.ScanReport scanReport;
        try {
            scanReport = scanner.scan(content);
        } catch (MediaScannerUnavailableException ex) {
            log.warn("Malware scan could not be completed; failing upload closed", ex);
            reject(ownerUserId, MediaValidationType.MALWARE_SCAN, "Scan could not be completed", null);
            throw new MediaException(MediaErrorCode.MEDIA_SCAN_UNAVAILABLE,
                    "The file could not be scanned. Please try again.");
        }
        if (!scanReport.clean()) {
            // The matched signature is recorded server-side for audit; never returned to the client.
            reject(ownerUserId, MediaValidationType.MALWARE_SCAN,
                    "Malware signature detected: " + scanReport.signature(), null);
            throw new MediaException(MediaErrorCode.MEDIA_INFECTED,
                    "This file failed a safety scan and was rejected.");
        }

        ImageNormalizer.NormalizedImage normalized;
        try {
            normalized = imageNormalizer.normalize(content, detectedType);
        } catch (ImageDecodeLimitException ex) {
            reject(ownerUserId, MediaValidationType.MIME_TYPE, "Image exceeds the decoder limits", null);
            throw new MediaException(MediaErrorCode.PROGRESSIVE_IMAGE_TOO_LARGE,
                    "Uploaded image is stored in several scans and is too large to decode that way.");
        } catch (ImageTooSmallException ex) {
            reject(ownerUserId, MediaValidationType.MIME_TYPE, "Image is smaller than the minimum size", null);
            throw new MediaException(MediaErrorCode.IMAGE_TOO_SMALL,
                    "Uploaded image is too small: its shorter side is below the minimum.");
        } catch (ImageNormalizationException ex) {
            reject(ownerUserId, MediaValidationType.MIME_TYPE, "Image could not be safely normalized", null);
            throw new MediaException(MediaErrorCode.INVALID_IMAGE,
                    "Uploaded image could not be decoded or exceeded safe dimensions.");
        }

        String normalizedContentType = normalized.contentType();
        byte[] normalizedContent = normalized.content();
        String checksum = Checksums.sha256Hex(normalizedContent);
        // Per owner and ignoring deleted files: another user's identical file must neither block
        // this upload nor reveal that it exists (CL-F38c).
        Optional<MediaFile> duplicate = mediaFiles.findLiveDuplicateForUpload(ownerUserId, checksum);
        if (duplicate.isPresent()) {
            return existingMedia(duplicate.get(), command.claimedRegion());
        }

        Instant now = clock.instant();
        // Checked only where a new file would be stored: a photo the owner already has was
        // answered above, at the limit too, and adds nothing to the count.
        if (constraints.limitsDailyUploads()) {
            Optional<Instant> fillsLimit = mediaFiles.findUploadFillingLimit(ownerUserId,
                    now.minus(MediaUploadConstraints.UPLOAD_LIMIT_WINDOW), constraints.dailyUploadLimit());
            if (fillsLimit.isPresent()) {
                // A place comes free when that upload has left the window.
                throw new MediaException(MediaErrorCode.MEDIA_QUOTA_EXCEEDED,
                        "Daily upload limit reached. Please try again later.",
                        Duration.between(now, fillsLimit.get().plus(MediaUploadConstraints.UPLOAD_LIMIT_WINDOW)));
            }
        }
        String objectKey = generateObjectKey(normalizedContentType);
        String smallObjectKey = normalized.small() == null ? null : smallObjectKey(objectKey);
        // Recorded and committed before the PUT is sent: if its outcome stays unknown (timeout,
        // broken connection, 5xx, crash), the store may still apply it at any later time, and an
        // erasure of this owner must not report SUCCESS until that write is accounted for.
        UUID writeId = objectWrites.recordPending(ownerUserId, objectKey);
        UUID smallWriteId = smallObjectKey == null ? null : objectWrites.recordPending(ownerUserId, smallObjectKey);
        MediaStoragePort.StoredObject stored;
        try {
            stored = storage.store(objectKey, normalizedContent, normalizedContentType);
        } catch (MediaStoragePort.WriteNotAppliedException rejected) {
            forgetRejectedWrite(writeId);
            if (smallWriteId != null) {
                forgetRejectedWrite(smallWriteId);
            }
            throw rejected;
        } catch (RuntimeException outcomeUnknown) {
            // The small copy was never sent: only the photo's write stays recorded.
            if (smallWriteId != null) {
                forgetRejectedWrite(smallWriteId);
            }
            throw outcomeUnknown;
        }
        StoredUploadCleanup cleanup = new StoredUploadCleanup(stored.objectKey(), writeId, smallObjectKey, smallWriteId);
        boolean cleanupManagedByTransaction = registerRollbackCleanup(cleanup);

        try {
            objectWrites.markApplied(writeId);
            if (smallObjectKey != null) {
                storeSmallCopy(cleanup, normalized.small(), normalizedContentType);
            }
            MediaFile media = MediaFile.create(ownerUserId, stored.bucket(), stored.objectKey(), smallObjectKey,
                    normalizedContentType, normalizedContent.length, checksum, null,
                    command.claimedRegion(), now);
            cleanup.mediaId = media.id();
            media.markReady(now);
            media = mediaFiles.save(media);

            recordPassed(media.id(), MediaValidationType.FILE_SIZE, now);
            recordPassed(media.id(), MediaValidationType.MIME_TYPE, now);
            recordPassed(media.id(), MediaValidationType.DUPLICATE, now);
            recordPassed(media.id(), MediaValidationType.MALWARE_SCAN, now);

            outbox.append(MediaUploadedEvent.of(media, now));
            // From the commit on, the media row accounts for the photo. The write of the small copy
            // stays recorded: a version before random keys, as after a step back, erases the photo a
            // row names and the owner's namespace, and would leave the copy behind.
            objectWrites.forgetWithCaller(writeId);
            return MediaUploadResult.created(media);
        } catch (RuntimeException ex) {
            if (!cleanupManagedByTransaction) {
                cleanupStoredObject(cleanup);
            }
            throw ex;
        }
    }

    /**
     * The owner uploaded a file they already have: the upload is answered with that file in the
     * state it is in, so a retry after a lost response, or a share started again, goes on with
     * the same media id. Nothing is stored, recorded or announced again; a claimed region sent
     * with the upload replaces the stored one, as the owner's own region update would. A file
     * that was rejected cannot answer an upload as its result: that match stays a refusal.
     */
    private MediaUploadResult existingMedia(MediaFile media, ClaimedRegion claimedRegion) {
        if (media.status() == MediaStatus.REJECTED) {
            reject(media.ownerUserId(), MediaValidationType.DUPLICATE, "Duplicate normalized checksum",
                    media.checksum());
            throw new MediaException(MediaErrorCode.DUPLICATE_MEDIA, "This file has already been uploaded.");
        }
        if (claimedRegion != null && !claimedRegion.equals(media.claimedRegion())) {
            media.setClaimedRegion(claimedRegion, clock.instant());
            media = mediaFiles.save(media);
        }
        log.info("Upload returned the owner's existing media mediaId={}", media.id());
        return MediaUploadResult.existing(media);
    }

    /** Metadata for the owner (or moderator/admin); unauthorized reads see NOT_FOUND. */
    @Transactional(readOnly = true)
    public MediaFile getMetadata(UUID mediaId, UUID requesterUserId, boolean canModerate) {
        return requireReadableMedia(mediaId, requesterUserId, canModerate);
    }

    /** Internal metadata (incl. claimed region) for trusted vision analysis. */
    @Transactional(readOnly = true)
    public MediaFile getMetadataForInternalCaller(UUID mediaId) {
        return requireActiveMedia(mediaId);
    }

    /** Owner sets/replaces the claimed parking region annotation; anyone else sees NOT_FOUND. */
    @Transactional
    public MediaFile setClaimedRegion(SetClaimedRegionCommand command) {
        requireWritableOwner(command.ownerUserId());
        MediaFile media = requireOwnedMedia(command.mediaId(), command.ownerUserId());
        media.setClaimedRegion(command.claimedRegion(), clock.instant());
        return mediaFiles.save(media);
    }

    /**
     * Generates a short-lived presigned GET URL for the media object — owner or
     * moderator/admin only, and only for {@link MediaStatus#READY} media. The URL is
     * created per request and never persisted.
     */
    @Transactional(readOnly = true)
    public MediaAccessUrl createAccessUrl(UUID mediaId, UUID requesterUserId, boolean canModerate) {
        return createAccessUrl(mediaId, requesterUserId, canModerate, MediaVariant.ORIGINAL);
    }

    /** As above, for the requested copy; media without a small copy serve the original. */
    @Transactional(readOnly = true)
    public MediaAccessUrl createAccessUrl(UUID mediaId, UUID requesterUserId, boolean canModerate,
                                          MediaVariant variant) {
        MediaFile media = requireReadableMedia(mediaId, requesterUserId, canModerate);
        return accessUrlFor(requireReady(media), variant);
    }

    /**
     * Internal-only variant without an ownership check: the caller is a trusted
     * internal service (e.g. parking-service) that has already authorized the
     * requester against its own domain rules (spot visibility). Reached only via
     * {@code /internal/**}, which the gateway never routes and which still requires
     * the shared {@code X-Gateway-Auth} secret. Non-{@code READY} media is treated as
     * not found (no signed URL is ever issued for unscanned media).
     */
    @Transactional(readOnly = true)
    public MediaAccessUrl createAccessUrlForInternalCaller(UUID mediaId) {
        return createAccessUrlForInternalCaller(mediaId, MediaVariant.ORIGINAL);
    }

    /** As above, for the requested copy; media without a small copy serve the original. */
    @Transactional(readOnly = true)
    public MediaAccessUrl createAccessUrlForInternalCaller(UUID mediaId, MediaVariant variant) {
        return accessUrlFor(requireReady(requireActiveMedia(mediaId)), variant);
    }

    /**
     * Raw content of a media object for a trusted internal service that must analyse
     * the actual image bytes (ai-validation-service vision classification). Reached
     * only via {@code /internal/**} (never gateway-routed, X-Gateway-Auth required).
     * Only {@link MediaStatus#READY} (scanned) media is served; anything else is
     * NOT_FOUND so unscanned bytes never leave this service.
     */
    @Transactional(readOnly = true)
    public MediaBinaryContent getContentForInternalCaller(UUID mediaId) {
        MediaFile media = requireReady(requireActiveMedia(mediaId));
        byte[] content = storage.load(media.objectKey());
        return new MediaBinaryContent(media.id(), media.contentType(), content);
    }

    /**
     * Current lifecycle status of a media object, for a trusted internal caller
     * (parking-service deciding whether a spot may reference it). Deleted/unknown
     * media is {@code MEDIA_NOT_FOUND}; otherwise the live {@link MediaStatus} is
     * returned so the caller can require {@code READY}.
     */
    @Transactional(readOnly = true)
    public MediaStatus getStatusForInternalCaller(UUID mediaId) {
        return requireActiveMedia(mediaId).status();
    }

    /**
     * Current lifecycle status of a media object for a trusted internal caller that
     * needs to bind the media to a user-owned resource. Unknown, deleted, or
     * non-owned media is answered as {@code MEDIA_NOT_FOUND} so callers can fail
     * closed without turning the endpoint into an ownership oracle.
     */
    @Transactional(readOnly = true)
    public MediaStatus getStatusForInternalAttachment(UUID mediaId, UUID expectedOwnerUserId) {
        return requireReadableMedia(mediaId, expectedOwnerUserId, false).status();
    }

    private MediaAccessUrl accessUrlFor(MediaFile media, MediaVariant requested) {
        boolean small = requested == MediaVariant.SMALL && media.smallObjectKey() != null;
        Instant signedAt = accessUrlPolicy.signingTime(clock.instant());
        String url = storage.generatePresignedGetUrl(small ? media.smallObjectKey() : media.objectKey(),
                signedAt, accessUrlPolicy.ttl());
        return new MediaAccessUrl(media.id(), url, signedAt.plus(accessUrlPolicy.ttl()),
                small ? MediaVariant.SMALL : MediaVariant.ORIGINAL);
    }

    /**
     * The checks of an owner's delete that need no other service: the owner may write, owns the
     * media, and no spot is known to use it ({@link MediaErrorCode#MEDIA_IN_USE} otherwise). The
     * caller then asks parking-service, outside any transaction, before {@link #delete}.
     */
    public void checkOwnerMayDelete(UUID mediaId, UUID requesterUserId) {
        requireWritableOwner(requesterUserId);
        requireNotAttached(requireOwnedMedia(mediaId, requesterUserId));
    }

    /**
     * Soft-deletes the media (owner only; anyone else sees NOT_FOUND) and, once that has committed,
     * best-effort removes the stored object. A photo a spot is known to use is refused with
     * {@link MediaErrorCode#MEDIA_IN_USE}; account erasure does not come through here.
     */
    public void delete(UUID mediaId, UUID requesterUserId) {
        // Fenced like every owner write: an erased owner's delete is refused, and the soft delete
        // commits before an erasure of the owner can start.
        requireWritableOwner(requesterUserId);
        MediaFile media = requireNotAttached(requireOwnedMedia(mediaId, requesterUserId));
        media.softDelete(clock.instant());
        mediaFiles.save(media);
        removeStoredObjectAfterCommit(media);
    }

    /**
     * Removes the deleted media's object only after the soft delete committed: removed earlier, a
     * failed commit would leave a READY row whose object is gone. Runs after the owner fence was
     * released, which is safe because every storage delete removes versions by id, so it can only
     * remove data, never add a delete marker. Best effort: the bytes are owned solely by this
     * service and a soft-deleted record is never served again, so a storage failure must not fail
     * the committed delete. An object left behind is still named by the deleted row, which stays
     * until an account erasure has removed every object it names.
     */
    private void removeStoredObjectAfterCommit(MediaFile media) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            // No transaction to wait for: the soft delete is already saved.
            removeDeletedObject(media);
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                removeDeletedObject(media);
            }
        });
    }

    private void removeDeletedObject(MediaFile media) {
        removeDeletedObject(media, media.objectKey());
        if (media.smallObjectKey() != null) {
            removeDeletedObject(media, media.smallObjectKey());
        }
    }

    private void removeDeletedObject(MediaFile media, String objectKey) {
        try {
            storage.delete(objectKey);
        } catch (RuntimeException ex) {
            log.warn("Soft-deleted media {} but failed to remove one of its storage objects ({})", media.id(),
                    ex.getClass().getSimpleName());
        }
    }

    /** Validation internals for the owner (or moderator/admin); others see NOT_FOUND. */
    @Transactional(readOnly = true)
    public List<MediaValidationResult> getValidationResults(UUID mediaId, UUID requesterUserId,
                                                            boolean canModerate) {
        requireReadableMedia(mediaId, requesterUserId, canModerate);
        return validationResults.findByMediaId(mediaId);
    }

    private MediaFile requireActiveMedia(UUID mediaId) {
        MediaFile media = mediaFiles.findById(mediaId)
                .orElseThrow(() -> new MediaException(MediaErrorCode.MEDIA_NOT_FOUND));
        if (media.isDeleted()) {
            throw new MediaException(MediaErrorCode.MEDIA_NOT_FOUND);
        }
        return media;
    }

    /**
     * Guards the serving paths: a signed URL is issued only for {@code READY} media.
     * Non-ready media is answered as NOT_FOUND so its existence/state cannot be probed.
     */
    private MediaFile requireReady(MediaFile media) {
        if (!media.isReady()) {
            throw new MediaException(MediaErrorCode.MEDIA_NOT_FOUND);
        }
        return media;
    }

    /**
     * Owner or moderator/admin only. Unauthorized requesters get NOT_FOUND (not
     * FORBIDDEN) so media ids cannot be probed/enumerated (IDOR prevention).
     */
    private MediaFile requireReadableMedia(UUID mediaId, UUID requesterUserId, boolean canModerate) {
        MediaFile media = requireActiveMedia(mediaId);
        if (!media.isOwnedBy(requesterUserId) && !canModerate) {
            throw new MediaException(MediaErrorCode.MEDIA_NOT_FOUND);
        }
        return media;
    }

    /**
     * Owner writes: anyone but the owner gets NOT_FOUND, the answer for an unknown id, so the write
     * endpoints cannot confirm that a media id exists either.
     */
    private MediaFile requireOwnedMedia(UUID mediaId, UUID ownerUserId) {
        MediaFile media = requireActiveMedia(mediaId);
        if (!media.isOwnedBy(ownerUserId)) {
            throw new MediaException(MediaErrorCode.MEDIA_NOT_FOUND);
        }
        return media;
    }

    private static MediaFile requireNotAttached(MediaFile media) {
        if (media.isAttached()) {
            throw new MediaException(MediaErrorCode.MEDIA_IN_USE, "This photo is used by a parking spot.");
        }
        return media;
    }

    /**
     * Joins the owner's erasure fence (U05) for the rest of the transaction and refuses the write
     * once the owner's account is erased or being erased. Nothing about the refused request is
     * recorded: an erased owner must not reappear in metadata or outbox events.
     */
    private void requireWritableOwner(UUID ownerUserId) {
        if (!ownerFence.admitWrite(ownerUserId)) {
            throw new MediaException(MediaErrorCode.ACCOUNT_ERASED, "This account is no longer active.");
        }
    }

    private void recordPassed(UUID mediaId, MediaValidationType type, Instant now) {
        validationResults.save(MediaValidationResult.of(mediaId, type, MediaValidationOutcome.PASSED, null, now));
    }

    private void reject(UUID ownerUserId, MediaValidationType type, String reason, String checksum) {
        // Recorded in its own transaction so it survives the rollback caused by the
        // exception the caller throws immediately after.
        rejectionRecorder.record(MediaRejectedEvent.of(ownerUserId, type, reason, checksum, clock.instant()));
    }

    private boolean registerRollbackCleanup(StoredUploadCleanup cleanup) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            return false;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                if (status != STATUS_COMMITTED) {
                    cleanupStoredObject(cleanup);
                }
            }
        });
        return true;
    }

    private void cleanupStoredObject(StoredUploadCleanup cleanup) {
        if (!cleanup.markCleanupStarted()) {
            return;
        }
        orphanCleanupAttempts.increment();
        RuntimeException failure = null;
        try {
            storage.delete(cleanup.objectKey);
            // Every version is confirmed gone and the PUT was applied, so it cannot apply again.
            objectWrites.forgetNow(cleanup.writeId);
        } catch (RuntimeException cleanupFailure) {
            failure = cleanupFailure;
        }
        if (cleanup.smallObjectKey != null) {
            try {
                cleanupSmallCopy(cleanup);
            } catch (RuntimeException cleanupFailure) {
                failure = failure == null ? cleanupFailure : failure;
            }
        }
        if (failure != null) {
            orphanCleanupFailures.increment();
            log.warn("Failed to remove stored object after upload transaction failure (mediaId={}, reason={})",
                    cleanup.safeMediaId(), failure.getClass().getSimpleName());
        }
    }

    private void cleanupSmallCopy(StoredUploadCleanup cleanup) {
        switch (cleanup.smallWrite) {
            // Never sent, so it can never be applied.
            case NOT_SENT -> objectWrites.forgetNow(cleanup.smallWriteId);
            case APPLIED -> {
                storage.delete(cleanup.smallObjectKey);
                objectWrites.forgetNow(cleanup.smallWriteId);
            }
            // Outcome unknown: no blind delete; the write stays recorded and an erasure of the
            // owner waits until its object is seen. Refused: already forgotten.
            case SENT, FORGOTTEN -> { }
        }
    }

    /**
     * Stores the small copy beside the photo. A PUT the store certainly refused is forgotten; any
     * failure fails the upload, whose cleanup then removes the photo (and the copy, if stored).
     */
    private void storeSmallCopy(StoredUploadCleanup cleanup, byte[] small, String contentType) {
        cleanup.smallWrite = SmallWrite.SENT;
        try {
            storage.store(cleanup.smallObjectKey, small, contentType);
        } catch (MediaStoragePort.WriteNotAppliedException rejected) {
            forgetRejectedWrite(cleanup.smallWriteId);
            cleanup.smallWrite = SmallWrite.FORGOTTEN;
            throw rejected;
        }
        cleanup.smallWrite = SmallWrite.APPLIED;
        objectWrites.markApplied(cleanup.smallWriteId);
    }

    private enum SmallWrite { NOT_SENT, SENT, APPLIED, FORGOTTEN }

    /** The store rejected the PUT or never received it: nothing to account for. */
    private void forgetRejectedWrite(UUID writeId) {
        try {
            objectWrites.forgetNow(writeId);
        } catch (RuntimeException ledgerFailure) {
            // The write stays recorded as of unknown outcome: an erasure of the owner waits on it.
            log.warn("Could not forget a rejected object write (writeId={}, reason={})", writeId,
                    ledgerFailure.getClass().getSimpleName());
        }
    }

    /**
     * A folder and a name of their own for every photo, both random. The key is part of the address
     * that everyone who sees the photo gets, so it carries neither the owner nor anything their
     * photos share, which would tell strangers which spots belong together. The folder has no
     * dashes: it is never the folder of a user id ({@link #objectKeyPrefix}).
     */
    private static String generateObjectKey(String contentType) {
        String extension = EXTENSION_BY_CONTENT_TYPE.getOrDefault(contentType, "");
        return "media/" + UUID.randomUUID().toString().replace("-", "") + "/" + UUID.randomUUID() + extension;
    }

    /** The small copy sits beside the photo, in the same folder. */
    static String smallObjectKey(String objectKey) {
        int extension = objectKey.lastIndexOf('.');
        return extension > objectKey.lastIndexOf('/')
                ? objectKey.substring(0, extension) + "-small" + objectKey.substring(extension)
                : objectKey + "-small";
    }

    /** The key namespace earlier versions stored every object of the owner under (account erasure sweeps it). */
    static String objectKeyPrefix(UUID ownerUserId) {
        return "media/" + ownerUserId + "/";
    }

    private static final class StoredUploadCleanup {
        private final String objectKey;
        private final UUID writeId;
        private final String smallObjectKey;
        private final UUID smallWriteId;
        private final AtomicBoolean cleanupStarted = new AtomicBoolean(false);
        private UUID mediaId;
        private volatile SmallWrite smallWrite = SmallWrite.NOT_SENT;

        private StoredUploadCleanup(String objectKey, UUID writeId, String smallObjectKey, UUID smallWriteId) {
            this.objectKey = objectKey;
            this.writeId = writeId;
            this.smallObjectKey = smallObjectKey;
            this.smallWriteId = smallWriteId;
        }

        private boolean markCleanupStarted() {
            return cleanupStarted.compareAndSet(false, true);
        }

        private String safeMediaId() {
            return mediaId == null ? "unassigned" : mediaId.toString();
        }
    }
}
