package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.command.SetClaimedRegionCommand;
import com.parkio.media.application.port.MediaFileRepository;
import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.ObjectWriteLedger;
import com.parkio.media.application.port.MediaScanner;
import com.parkio.media.application.port.MediaScannerUnavailableException;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.MediaValidationResultRepository;
import com.parkio.media.application.port.OutboxEventAppender;
import com.parkio.media.application.result.MediaAccessUrl;
import com.parkio.media.application.result.MediaUploadResult;
import com.parkio.media.domain.ClaimedRegion;
import com.parkio.media.domain.MediaFile;
import com.parkio.media.domain.MediaStatus;
import com.parkio.media.domain.MediaValidationOutcome;
import com.parkio.media.domain.MediaValidationResult;
import com.parkio.media.domain.MediaValidationType;
import com.parkio.media.domain.event.MediaEvent;
import com.parkio.media.domain.event.MediaRejectedEvent;
import com.parkio.media.domain.event.MediaUploadedEvent;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import com.parkio.media.infrastructure.image.ImageIoImageNormalizer;
import com.parkio.media.shared.Checksums;
import com.parkio.media.testsupport.TestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.zip.CRC32;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Behavioural unit tests for {@link MediaApplicationService} using in-memory fake
 * ports (incl. a fake storage adapter) — no Spring context, no database, no MinIO.
 */
class MediaApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    private static final long MAX_SIZE = 1_000_000;
    private static final Duration ACCESS_URL_TTL = Duration.ofMinutes(5);

    private FakeMediaFileRepository mediaFiles;
    private FakeMediaValidationResultRepository validationResults;
    private FakeMediaStoragePort storage;
    private FakeMediaScanner scanner;
    private FakeOutboxEventAppender outbox;
    private SimpleMeterRegistry meterRegistry;
    private FakeMediaOwnerFence ownerFence;
    private FakeObjectWriteLedger objectWrites;
    private MediaApplicationService service;
    private final FakeTransactionManager transactionManager = new FakeTransactionManager();
    private final TransactionTemplate transactions = new TransactionTemplate(transactionManager);

    @BeforeEach
    void setUp() {
        mediaFiles = new FakeMediaFileRepository();
        validationResults = new FakeMediaValidationResultRepository();
        storage = new FakeMediaStoragePort();
        scanner = new FakeMediaScanner();
        outbox = new FakeOutboxEventAppender();
        meterRegistry = new SimpleMeterRegistry();
        ownerFence = new FakeMediaOwnerFence();
        objectWrites = new FakeObjectWriteLedger();
        service = serviceWithDailyLimit(0);
    }

    private MediaApplicationService serviceWithDailyLimit(int dailyUploadLimit) {
        return serviceWith(dailyUploadLimit, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private MediaApplicationService serviceWith(int dailyUploadLimit, Clock clock) {
        return serviceWith(new MediaUploadConstraints(
                Set.of("image/jpeg", "image/png"), MAX_SIZE, 1_000, 1_000, 1_000_000, dailyUploadLimit), clock);
    }

    private MediaApplicationService serviceWithMinimumShortEdge(int minimumShortEdge) {
        return serviceWith(new MediaUploadConstraints(Set.of("image/jpeg", "image/png"), MAX_SIZE, 2_000, 2_000,
                4_000_000, 0, minimumShortEdge), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private MediaApplicationService serviceWith(MediaUploadConstraints constraints, Clock clock) {
        return new MediaApplicationService(mediaFiles, validationResults, storage,
                new ImageIoImageNormalizer(constraints), scanner, outbox,
                new MediaRejectionRecorder(outbox), constraints,
                new MediaAccessUrlPolicy(ACCESS_URL_TTL), ownerFence, objectWrites, clock, meterRegistry);
    }

    @Test
    void anUploadPastTheDailyLimitIsRefusedAndStoresNothing() {
        MediaApplicationService limited = serviceWithDailyLimit(2);
        UUID owner = UUID.randomUUID();
        limited.upload(jpeg(owner, new byte[]{71, 71, 71}));
        limited.upload(jpeg(owner, new byte[]{72, 72, 72}));

        assertThatThrownBy(() -> limited.upload(jpeg(owner, new byte[]{73, 73, 73})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_QUOTA_EXCEEDED);

        assertThat(storage.objects).hasSize(2);
        assertThat(mediaFiles.byId).hasSize(2);
        assertThat(outbox.events).hasSize(2).allMatch(MediaUploadedEvent.class::isInstance);
    }

    @Test
    void aRepeatedUploadNeitherCountsTowardsTheDailyLimitNorIsRefusedAtIt() {
        MediaApplicationService limited = serviceWithDailyLimit(2);
        UUID owner = UUID.randomUUID();
        UploadMediaCommand photo = jpeg(owner, new byte[]{79, 79, 79});
        UUID mediaId = limited.upload(photo).mediaId();
        limited.upload(photo);
        limited.upload(photo);
        // Still the second upload of two, after three of the same photo.
        limited.upload(jpeg(owner, new byte[]{80, 80, 80}));

        // At the limit the photo the owner already has is still answered; a new one is not.
        assertThat(limited.upload(photo).mediaId()).isEqualTo(mediaId);
        assertThatThrownBy(() -> limited.upload(jpeg(owner, new byte[]{81, 81, 81})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_QUOTA_EXCEEDED);
        assertThat(mediaFiles.byId).hasSize(2);
    }

    @Test
    void theDailyLimitCountsDeletedUploadsButNotOlderOnesOrAnotherAccounts() {
        MediaApplicationService limited = serviceWithDailyLimit(2);
        UUID owner = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        MediaFile yesterday = MediaFile.create(owner, "bucket", "media/" + owner + "/old.jpg", "image/jpeg", 10,
                "checksum-of-an-older-upload", null, NOW.minus(Duration.ofHours(25)));
        mediaFiles.byId.put(yesterday.id(), yesterday);
        limited.upload(jpeg(other, new byte[]{74, 74, 74}));
        limited.upload(jpeg(other, new byte[]{75, 75, 75}));

        MediaUploadResult first = limited.upload(jpeg(owner, new byte[]{76, 76, 76}));
        limited.delete(first.mediaId(), owner);
        limited.upload(jpeg(owner, new byte[]{77, 77, 77}));

        assertThatThrownBy(() -> limited.upload(jpeg(owner, new byte[]{78, 78, 78})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_QUOTA_EXCEEDED);
    }

    @Test
    void theRefusalAtTheDailyLimitSaysWhenAPlaceComesFree() {
        MediaApplicationService limited = serviceWithDailyLimit(2);
        UUID owner = UUID.randomUUID();
        uploadedHoursAgo(owner, 20);
        uploadedHoursAgo(owner, 1);

        // At the limit: when the oldest counted upload is a day old.
        MediaException atLimit = (MediaException) catchThrowable(
                () -> limited.upload(jpeg(owner, new byte[]{82, 82, 82})));
        assertThat(atLimit.retryAfter()).contains(Duration.ofHours(4));

        // Above it, as after the limit was lowered: the oldest leaving the window frees no place yet.
        uploadedHoursAgo(owner, 10);
        MediaException aboveLimit = (MediaException) catchThrowable(
                () -> limited.upload(jpeg(owner, new byte[]{82, 82, 82})));
        assertThat(aboveLimit.retryAfter()).contains(Duration.ofHours(14));
    }

    private void uploadedHoursAgo(UUID owner, int hours) {
        MediaFile earlier = MediaFile.create(owner, "bucket", "media/" + owner + "/" + hours + ".jpg", "image/jpeg",
                10, "checksum-of-the-upload-" + hours, null, NOW.minus(Duration.ofHours(hours)));
        mediaFiles.byId.put(earlier.id(), earlier);
    }

    @Test
    void uploadRecordsItsWriteBeforeThePutAndHandsItToTheCommittedRow() {
        UUID owner = UUID.randomUUID();

        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{51, 51, 51}));

        String key = mediaFiles.byId.get(result.mediaId()).objectKey();
        assertThat(objectWrites.events).containsExactly("pending " + key + " stored=false", "applied", "forgetWithCaller");
        assertThat(objectWrites.states).isEmpty();
    }

    @Test
    void rejectedPutForgetsItsWrite() {
        UUID owner = UUID.randomUUID();
        storage.storeFailure = new MediaStoragePort.WriteNotAppliedException("rejected", null);

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{52, 52, 52}))).isSameAs(storage.storeFailure);

        assertThat(objectWrites.events).hasSize(2).last().isEqualTo("forgetNow");
        assertThat(objectWrites.states).isEmpty();
    }

    @Test
    void putOfUnknownOutcomeStaysRecordedAsPending() {
        UUID owner = UUID.randomUUID();
        storage.storeFailure = new IllegalStateException("timeout; the store may still apply it");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{53, 53, 53}))).isSameAs(storage.storeFailure);

        assertThat(objectWrites.states.values()).containsExactly("PENDING");
        assertThat(storage.deleteAttempts).as("no blind cleanup of a write of unknown outcome").isZero();
    }

    @Test
    void rollbackCleanupForgetsTheWriteOnlyOnceItsObjectIsGone() {
        UUID owner = UUID.randomUUID();
        mediaFiles.saveFailure = new IllegalStateException("database save failed");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{54, 54, 54}))).isSameAs(mediaFiles.saveFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(objectWrites.events).endsWith("applied", "forgetNow");
        assertThat(objectWrites.states).isEmpty();
    }

    @Test
    void failedRollbackCleanupKeepsTheAppliedWriteRecorded() {
        UUID owner = UUID.randomUUID();
        mediaFiles.saveFailure = new IllegalStateException("database save failed");
        storage.deleteFailure = new IllegalStateException("delete not confirmed");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{55, 55, 55}))).isSameAs(mediaFiles.saveFailure);

        assertThat(objectWrites.states.values()).containsExactly("APPLIED");
    }

    @Test
    void uploadJoinsTheOwnerFenceBeforeAnythingElse() {
        UUID owner = UUID.randomUUID();

        service.upload(jpeg(owner, new byte[]{41, 41, 41}));

        assertThat(ownerFence.admitted).containsExactly(owner);
    }

    @Test
    void uploadOfAnErasedOwnerIsRefusedWithoutStoringOrRecordingAnything() {
        UUID owner = UUID.randomUUID();
        ownerFence.erased.add(owner);

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{42, 42, 42})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.ACCOUNT_ERASED);

        assertThat(storage.objects).isEmpty();
        assertThat(mediaFiles.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(scanner.scanCount).isZero();
    }

    @Test
    void emptyUploadOfAnErasedOwnerRecordsNoRejectionEvent() {
        UUID owner = UUID.randomUUID();
        ownerFence.erased.add(owner);

        assertThatThrownBy(() -> service.upload(new UploadMediaCommand(owner, "image/jpeg", new byte[0])))
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.ACCOUNT_ERASED);

        assertThat(outbox.events).isEmpty();
    }

    @Test
    void deleteByAnErasedOwnerIsRefusedBeforeTouchingStorage() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{44, 44, 44}));
        ownerFence.erased.add(owner);

        assertThatThrownBy(() -> service.delete(uploaded.mediaId(), owner))
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.ACCOUNT_ERASED);

        assertThat(storage.deleteAttempts).isZero();
        assertThat(mediaFiles.byId.get(uploaded.mediaId()).isDeleted()).isFalse();
    }

    @Test
    void claimedRegionUpdateOfAnErasedOwnerIsRefused() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{43, 43, 43}));
        ownerFence.erased.add(owner);
        SetClaimedRegionCommand command = new SetClaimedRegionCommand(
                uploaded.mediaId(), owner, new ClaimedRegion(0.1, 0.1, 0.5, 0.5));

        assertThatThrownBy(() -> service.setClaimedRegion(command))
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.ACCOUNT_ERASED);
    }

    private static final byte[] JPEG_MAGIC = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF};
    private static final byte[] PNG_MAGIC = {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
    private static final byte[] WEBP_MAGIC =
            {'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P'};

    /** Builds a command with a real JPEG image; {@code body} tweaks pixel color for duplicate tests. */
    private UploadMediaCommand jpeg(UUID owner, byte[] body) {
        return new UploadMediaCommand(owner, "image/jpeg", jpegBytes(16, 16, Arrays.hashCode(body)));
    }

    private static byte[] withMagic(byte[] magic, byte[] body) {
        byte[] out = new byte[magic.length + body.length];
        System.arraycopy(magic, 0, out, 0, magic.length);
        System.arraycopy(body, 0, out, magic.length, body.length);
        return out;
    }

    @Test
    void uploadStoresMetadataValidationResultsAndOutboxEvent() {
        UUID owner = UUID.randomUUID();

        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3, 4}));

        assertThat(result.status()).isEqualTo(MediaStatus.READY);
        assertThat(result.contentType()).isEqualTo("image/jpeg");
        assertThat(result.fileSize()).isEqualTo(storage.objects.values().iterator().next().length);

        MediaFile stored = mediaFiles.findById(result.mediaId()).orElseThrow();
        assertThat(stored.ownerUserId()).isEqualTo(owner);
        assertThat(stored.checksum()).isNotBlank();
        // Random parts only: neither the owner nor the original filename is used for the key.
        assertThat(stored.objectKey())
                .matches("media/[0-9a-f]{32}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.jpg")
                .doesNotContain(owner.toString().replace("-", ""));

        // Bytes landed in storage under the generated key.
        assertThat(storage.objects).containsKey(stored.objectKey());

        // Synchronous validations (incl. the malware scan) are recorded as PASSED.
        assertThat(validationResults.findByMediaId(result.mediaId()))
                .extracting(MediaValidationResult::validationType)
                .containsExactlyInAnyOrder(MediaValidationType.FILE_SIZE,
                        MediaValidationType.MIME_TYPE, MediaValidationType.DUPLICATE,
                        MediaValidationType.MALWARE_SCAN);
        assertThat(validationResults.findByMediaId(result.mediaId()))
                .allMatch(r -> r.result() == MediaValidationOutcome.PASSED);
        assertThat(scanner.scanCount).isEqualTo(1);

        assertThat(outbox.events).singleElement().isInstanceOf(MediaUploadedEvent.class);
        assertThat(storage.deleteAttempts).isZero();
        assertThat(cleanupAttempts()).isZero();
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void uploadCleansStoredObjectWhenMediaSaveFailsAfterStorageSucceeds() {
        UUID owner = UUID.randomUUID();
        mediaFiles.saveFailure = new IllegalStateException("database save failed");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{7, 7, 7})))
                .isSameAs(mediaFiles.saveFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isEqualTo(1);
        assertThat(cleanupAttempts()).isEqualTo(1.0);
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void uploadCleansStoredObjectWhenValidationSaveFailsAfterStorageSucceeds() {
        UUID owner = UUID.randomUUID();
        validationResults.saveFailure = new IllegalStateException("validation save failed");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{8, 8, 8})))
                .isSameAs(validationResults.saveFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isEqualTo(1);
        assertThat(cleanupAttempts()).isEqualTo(1.0);
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void uploadCleansStoredObjectWhenOutboxAppendFailsAfterStorageSucceeds() {
        UUID owner = UUID.randomUUID();
        outbox.appendFailure = new IllegalStateException("outbox append failed");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{9, 9, 9})))
                .isSameAs(outbox.appendFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isEqualTo(1);
        assertThat(cleanupAttempts()).isEqualTo(1.0);
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void cleanupDeleteFailureDoesNotMaskOriginalUploadFailure() {
        UUID owner = UUID.randomUUID();
        outbox.appendFailure = new IllegalStateException("outbox append failed");
        storage.deleteFailure = new IllegalStateException("delete failed with object key hidden from logs");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{10, 10, 10})))
                .isSameAs(outbox.appendFailure);

        assertThat(storage.objects).hasSize(1);
        assertThat(storage.deleteAttempts).isEqualTo(1);
        assertThat(cleanupAttempts()).isEqualTo(1.0);
        assertThat(cleanupFailures()).isEqualTo(1.0);
    }

    @Test
    void storageFailureBeforeDatabaseWorkDoesNotAttemptCleanupDelete() {
        UUID owner = UUID.randomUUID();
        storage.storeFailure = new IllegalStateException("storage down");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{11, 11, 11})))
                .isSameAs(storage.storeFailure);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isZero();
        assertThat(cleanupAttempts()).isZero();
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void transactionRollbackAfterSuccessfulUploadDeletesStoredObject() {
        UUID owner = UUID.randomUUID();
        TransactionSynchronizationManager.initSynchronization();
        try {
            MediaUploadResult result = service.upload(jpeg(owner, new byte[]{12, 12, 12}));
            MediaFile media = mediaFiles.findById(result.mediaId()).orElseThrow();

            assertThat(storage.objects).containsKey(media.objectKey());
            assertThat(TransactionSynchronizationManager.getSynchronizations()).hasSize(1);

            TransactionSynchronizationManager.getSynchronizations()
                    .forEach(sync -> sync.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK));

            assertThat(storage.objects).doesNotContainKey(media.objectKey());
            assertThat(storage.deleteAttempts).isEqualTo(1);
            assertThat(cleanupAttempts()).isEqualTo(1.0);
            assertThat(cleanupFailures()).isZero();
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void uploadAcceptsValidPngByDetectedBytes() {
        UUID owner = UUID.randomUUID();

        MediaUploadResult result = service.upload(
                new UploadMediaCommand(owner, "image/png", pngBytes(16, 16)));

        assertThat(result.status()).isEqualTo(MediaStatus.READY);
        assertThat(result.contentType()).isEqualTo("image/jpeg");
        assertThat(mediaFiles.findById(result.mediaId()).orElseThrow().objectKey()).endsWith(".jpg");
    }

    @Test
    void uploadRefusesWebpAsAnUnsupportedTypeBeforeScanning() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(
                new UploadMediaCommand(owner, "image/webp", withMagic(WEBP_MAGIC, new byte[]{1, 2}))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE);

        // Refused up front like any type off the allow-list: never scanned, decoded or stored.
        assertThat(scanner.scanCount).isZero();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRefusesWebpBytesDeclaredAsJpegAsAContentMismatch() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(
                new UploadMediaCommand(owner, "image/jpeg", withMagic(WEBP_MAGIC, new byte[]{1, 2}))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE);

        assertThat(scanner.scanCount).isZero();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsDeclaredJpegWithNonImageBytes() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() ->
                service.upload(new UploadMediaCommand(owner, "image/jpeg", new byte[]{1, 2, 3, 4, 5})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsDeclaredPngButJpegBytes() {
        UUID owner = UUID.randomUUID();

        // Declared PNG, but the bytes are JPEG → conflict → 415.
        assertThatThrownBy(() ->
                service.upload(new UploadMediaCommand(owner, "image/png", jpegBytes(16, 16, 9))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsUnsupportedMimeType() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(new UploadMediaCommand(owner, "application/pdf", new byte[]{1, 2})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.UNSUPPORTED_MEDIA_TYPE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsFileExceedingMaxSize() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(
                new UploadMediaCommand(owner, "image/jpeg", withMagic(JPEG_MAGIC, new byte[(int) MAX_SIZE + 1]))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.FILE_TOO_LARGE);

        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.FILE_SIZE);
    }

    @Test
    void uploadRejectsEmptyFile() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(new UploadMediaCommand(owner, "image/jpeg", new byte[0])))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.EMPTY_FILE);

        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.FILE_SIZE);
    }

    @Test
    void uploadingAPhotoAgainReturnsTheOwnersExistingMedia() {
        UUID owner = UUID.randomUUID();
        byte[] content = {9, 8, 7, 6, 5};
        MediaUploadResult first = service.upload(jpeg(owner, content));

        MediaUploadResult again = service.upload(jpeg(owner, content));

        assertThat(first.created()).isTrue();
        assertThat(again.created()).isFalse();
        assertThat(again.mediaId()).isEqualTo(first.mediaId());
        assertThat(again.status()).isEqualTo(MediaStatus.READY);
        // Nothing was stored, recorded or announced for the repeated upload.
        assertThat(storage.objects).hasSize(1);
        assertThat(mediaFiles.byId).hasSize(1);
        assertThat(objectWrites.events).hasSize(3);
        assertThat(validationResults.all).hasSize(4);
        assertThat(outbox.events).singleElement().isInstanceOf(MediaUploadedEvent.class);
    }

    @Test
    void aRepeatedUploadCarriesItsClaimedRegionOverToTheExistingMedia() {
        UUID owner = UUID.randomUUID();
        byte[] content = {9, 8, 7, 6, 4};
        MediaUploadResult first = service.upload(jpeg(owner, content));
        ClaimedRegion region = new ClaimedRegion(0.1, 0.2, 0.3, 0.4);

        MediaUploadResult again = service.upload(
                new UploadMediaCommand(owner, "image/jpeg", jpeg(owner, content).content(), region));

        assertThat(again.mediaId()).isEqualTo(first.mediaId());
        assertThat(again.claimedRegion()).isEqualTo(region);
        assertThat(mediaFiles.byId.get(first.mediaId()).claimedRegion()).isEqualTo(region);
    }

    @Test
    void aRepeatedUploadOfAPhotoStillBeingScannedReturnsItInItsCurrentState() {
        UUID owner = UUID.randomUUID();
        byte[] content = {9, 8, 7, 6, 3};
        MediaFile unscanned = leaveOwnerWith(owner, content, MediaStatus.PENDING_SCAN);

        MediaUploadResult again = service.upload(jpeg(owner, content));

        assertThat(again.created()).isFalse();
        assertThat(again.mediaId()).isEqualTo(unscanned.id());
        assertThat(again.status()).isEqualTo(MediaStatus.PENDING_SCAN);
        assertThat(storage.objects).hasSize(1);
        assertThat(mediaFiles.byId).hasSize(1);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aRepeatedUploadOfARejectedPhotoIsStillRefusedAsADuplicate() {
        UUID owner = UUID.randomUUID();
        byte[] content = {9, 8, 7, 6, 2};
        leaveOwnerWith(owner, content, MediaStatus.REJECTED);

        assertThatThrownBy(() -> service.upload(jpeg(owner, content)))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.DUPLICATE_MEDIA);

        assertThat(storage.objects).hasSize(1);
        assertThat(mediaFiles.byId).hasSize(1);
        assertRejectedEvent(MediaValidationType.DUPLICATE);
    }

    /** The owner's only file of {@code content} is in {@code status}; nothing has been announced yet. */
    private MediaFile leaveOwnerWith(UUID owner, byte[] content, MediaStatus status) {
        MediaFile ready = mediaFiles.byId.get(service.upload(jpeg(owner, content)).mediaId());
        MediaFile file = new MediaFile(UUID.randomUUID(), owner, ready.bucketName(), ready.objectKey(),
                ready.contentType(), ready.fileSize(), ready.checksum(), null, null, status, NOW, NOW, null, null);
        mediaFiles.byId.clear();
        mediaFiles.byId.put(file.id(), file);
        outbox.events.clear();
        return file;
    }

    @Test
    void anotherOwnersIdenticalFileDoesNotBlockAnUpload() {
        byte[] content = {9, 8, 7, 6, 5};
        MediaUploadResult first = service.upload(jpeg(UUID.randomUUID(), content));

        MediaUploadResult second = service.upload(jpeg(UUID.randomUUID(), content));

        assertThat(second.created()).isTrue();
        assertThat(second.mediaId()).isNotEqualTo(first.mediaId());
        assertThat(second.status()).isEqualTo(MediaStatus.READY);
        assertThat(mediaFiles.byId).hasSize(2);
        assertThat(storage.objects).hasSize(2);
    }

    @Test
    void anOwnerMayUploadAFileAgainAfterDeletingIt() {
        UUID owner = UUID.randomUUID();
        byte[] content = {9, 8, 7, 6, 5};
        MediaUploadResult first = service.upload(jpeg(owner, content));
        service.delete(first.mediaId(), owner);

        MediaUploadResult again = service.upload(jpeg(owner, content));

        assertThat(again.status()).isEqualTo(MediaStatus.READY);
        assertThat(again.mediaId()).isNotEqualTo(first.mediaId());
    }

    @Test
    void uploadStripsJpegExifGpsMetadataAndStoresNormalizedBytesOnly() {
        UUID owner = UUID.randomUUID();
        byte[] original = jpegWithExifGpsMetadata();

        MediaUploadResult result = service.upload(new UploadMediaCommand(owner, "image/jpeg", original));

        MediaFile stored = mediaFiles.findById(result.mediaId()).orElseThrow();
        byte[] storedBytes = storage.objects.get(stored.objectKey());
        assertThat(asAscii(storedBytes)).doesNotContain("Exif", "GPS", "secret-device");
        assertThat(storedBytes).isNotEqualTo(original);
        assertThat(stored.contentType()).isEqualTo("image/jpeg");
        assertThat(stored.fileSize()).isEqualTo(storedBytes.length);
    }

    @Test
    void uploadStripsPngTextMetadataByReencodingToJpeg() {
        UUID owner = UUID.randomUUID();
        byte[] original = pngWithTextMetadata("GPS", "secret-location");

        MediaUploadResult result = service.upload(new UploadMediaCommand(owner, "image/png", original));

        MediaFile stored = mediaFiles.findById(result.mediaId()).orElseThrow();
        byte[] storedBytes = storage.objects.get(stored.objectKey());
        assertThat(asAscii(storedBytes)).doesNotContain("GPS", "secret-location");
        assertThat(stored.contentType()).isEqualTo("image/jpeg");
        assertThat(stored.objectKey()).endsWith(".jpg");
    }

    @Test
    void uploadRejectsCorruptImageThatPassesMagicBytes() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(
                new UploadMediaCommand(owner, "image/jpeg", withMagic(JPEG_MAGIC, new byte[]{1, 2, 3, 4, 5}))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.INVALID_IMAGE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsAJpegOverTheDecoderLimitsWithItsOwnCode() {
        UUID owner = UUID.randomUUID();
        byte[] fiftyScans = TestImages.withRepeatedScan(TestImages.progressivePhotoJpeg(64, 48), 40);

        assertThatThrownBy(() -> service.upload(new UploadMediaCommand(owner, "image/jpeg", fiftyScans)))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.PROGRESSIVE_IMAGE_TOO_LARGE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void uploadRejectsImageWithOversizedDimensions() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.upload(
                new UploadMediaCommand(owner, "image/png", pngBytes(1_001, 20))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.INVALID_IMAGE);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertRejectedEvent(MediaValidationType.MIME_TYPE);
    }

    @Test
    void aPhotoWhoseShorterSideIsBelowTheMinimumIsRefusedAsTooSmall() {
        MediaApplicationService minimum = serviceWithMinimumShortEdge(480);
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> minimum.upload(photo(owner, 900, 479)))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.IMAGE_TOO_SMALL);
        assertThatThrownBy(() -> minimum.upload(new UploadMediaCommand(owner, "image/png", pngBytes(48, 48))))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.IMAGE_TOO_SMALL);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertThat(outbox.events).hasSize(2).allMatch(MediaRejectedEvent.class::isInstance);
    }

    @Test
    void aPhotoWhoseShorterSideReachesTheMinimumIsAccepted() {
        MediaApplicationService minimum = serviceWithMinimumShortEdge(480);
        UUID owner = UUID.randomUUID();

        assertThat(minimum.upload(photo(owner, 480, 900)).mediaId()).isNotNull();
        // A wide panorama reduced to 1600 px by the apps still passes.
        assertThat(minimum.upload(photo(owner, 1600, 533)).mediaId()).isNotNull();
    }

    @Test
    void theMinimumIsMeasuredOnTheUprightPhoto() {
        MediaApplicationService minimum = serviceWithMinimumShortEdge(480);
        UUID owner = UUID.randomUUID();
        // Stored 479 x 900 and turned a quarter by its EXIF orientation: upright it is 900 x 479.
        byte[] turned = TestImages.withExifOrientation(TestImages.photoJpeg(479, 900), 6);

        assertThatThrownBy(() -> minimum.upload(new UploadMediaCommand(owner, "image/jpeg", turned)))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.IMAGE_TOO_SMALL);
        byte[] turnedLargeEnough = TestImages.withExifOrientation(TestImages.photoJpeg(480, 900), 6);
        assertThat(minimum.upload(new UploadMediaCommand(owner, "image/jpeg", turnedLargeEnough)).mediaId())
                .isNotNull();
    }

    @Test
    void aMinimumOfZeroSwitchesTheCheckOff() {
        MediaApplicationService noMinimum = serviceWithMinimumShortEdge(0);

        assertThat(noMinimum.upload(new UploadMediaCommand(UUID.randomUUID(), "image/png", pngBytes(48, 48)))
                .mediaId()).isNotNull();
    }

    @Test
    void checksumUsesNormalizedStoredBytes() {
        UUID owner = UUID.randomUUID();
        byte[] original = pngWithTextMetadata("GPS", "checksum-secret");

        MediaUploadResult result = service.upload(new UploadMediaCommand(owner, "image/png", original));

        MediaFile stored = mediaFiles.findById(result.mediaId()).orElseThrow();
        byte[] storedBytes = storage.objects.get(stored.objectKey());
        assertThat(stored.checksum()).isEqualTo(Checksums.sha256Hex(storedBytes));
        assertThat(stored.checksum()).isNotEqualTo(Checksums.sha256Hex(original));
    }

    @Test
    void malwareScanReceivesOriginalBytesBeforeNormalization() {
        UUID owner = UUID.randomUUID();
        byte[] original = pngWithTextMetadata("GPS", "scan-original");

        MediaUploadResult result = service.upload(new UploadMediaCommand(owner, "image/png", original));

        MediaFile stored = mediaFiles.findById(result.mediaId()).orElseThrow();
        assertThat(scanner.lastContent).isEqualTo(original);
        assertThat(storage.objects.get(stored.objectKey())).isNotEqualTo(original);
    }

    @Test
    void uploadRejectsInfectedFileWithoutStoring() {
        UUID owner = UUID.randomUUID();
        scanner.verdict = MediaScanner.ScanReport.ofInfected("Eicar-Test-Signature");

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{1, 2, 3, 4})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_INFECTED);

        // Infected bytes never reach storage and no media row is persisted.
        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isZero();
        assertThat(mediaFiles.byId).isEmpty();
        assertRejectedEvent(MediaValidationType.MALWARE_SCAN);
    }

    @Test
    void uploadFailsClosedWhenScannerUnavailable() {
        UUID owner = UUID.randomUUID();
        scanner.unavailable = true;

        assertThatThrownBy(() -> service.upload(jpeg(owner, new byte[]{1, 2, 3, 4})))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_SCAN_UNAVAILABLE);

        // Fail closed: nothing stored, nothing persisted — media never becomes READY.
        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleteAttempts).isZero();
        assertThat(mediaFiles.byId).isEmpty();
        assertRejectedEvent(MediaValidationType.MALWARE_SCAN);
    }

    @Test
    void ownerCanReadMetadata() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));

        MediaFile media = service.getMetadata(result.mediaId(), owner, false);

        assertThat(media.id()).isEqualTo(result.mediaId());
        assertThat(media.ownerUserId()).isEqualTo(owner);
    }

    @Test
    void nonOwnerMetadataReadIsAnsweredAsNotFound() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));

        assertThatThrownBy(() -> service.getMetadata(result.mediaId(), UUID.randomUUID(), false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void moderatorCanReadAnotherUsersMetadata() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));

        MediaFile media = service.getMetadata(result.mediaId(), UUID.randomUUID(), true);

        assertThat(media.id()).isEqualTo(result.mediaId());
    }

    @Test
    void getMetadataThrowsWhenMissing() {
        UUID requester = UUID.randomUUID();
        assertThatThrownBy(() -> service.getMetadata(UUID.randomUUID(), requester, false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void ownerObtainsShortLivedAccessUrlThatIsNeverPersisted() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));
        String objectKey = mediaFiles.findById(result.mediaId()).orElseThrow().objectKey();

        MediaAccessUrl accessUrl = service.createAccessUrl(result.mediaId(), owner, false);

        assertThat(accessUrl.mediaId()).isEqualTo(result.mediaId());
        assertThat(accessUrl.url()).startsWith("https://signed.example/" + objectKey + "?ttl=" + ACCESS_URL_TTL);
        assertThat(accessUrl.expiresAt()).isEqualTo(NOW.plus(ACCESS_URL_TTL));
        // Generated per request — nothing about the URL is stored on the aggregate.
        assertThat(storage.presignedKeys).containsExactly(objectKey);
    }

    /** Everyone who may see a spot gets its photo's address, so the address must not say whose photo it is. */
    @Test
    void aPhotosAddressNamesNeitherItsOwnerNorAnotherPhotoOfTheirs() {
        UUID owner = UUID.randomUUID();
        MediaFile first = mediaFiles.byId.get(service.upload(photo(owner, 900, 600)).mediaId());
        MediaFile second = mediaFiles.byId.get(service.upload(photo(owner, 900, 700)).mediaId());

        for (MediaFile media : List.of(first, second)) {
            for (MediaVariant variant : MediaVariant.values()) {
                MediaAccessUrl address = service.createAccessUrlForInternalCaller(media.id(), variant);
                assertThat(address.variant()).isEqualTo(variant);
                assertThat(address.url()).doesNotContain(owner.toString())
                        .doesNotContain(owner.toString().replace("-", ""));
            }
        }
        // A part that stayed the same for an owner would still tell that two spots were shared by one person.
        assertThat(folderOf(first.objectKey())).isNotEqualTo(folderOf(second.objectKey()));
    }

    private static String folderOf(String objectKey) {
        return objectKey.substring(0, objectKey.lastIndexOf('/') + 1);
    }

    @Test
    void accessUrlDeniedForNonReadyMedia() {
        UUID owner = UUID.randomUUID();
        // A media row that has not passed the scan yet (PENDING_SCAN), saved directly.
        MediaFile pending = MediaFile.create(owner, "bucket", "media/" + owner + "/x.jpg",
                "image/jpeg", 10, "checksum-pending", null, NOW);
        mediaFiles.save(pending);

        // Even the owner cannot get a signed URL until the media is READY; answered as NOT_FOUND.
        assertThatThrownBy(() -> service.createAccessUrl(pending.id(), owner, false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
        // The internal (parking-mediated) path is also denied for non-READY media.
        assertThatThrownBy(() -> service.createAccessUrlForInternalCaller(pending.id()))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
        assertThat(storage.presignedKeys).isEmpty();
    }

    @Test
    void internalStatusReportsLifecycleState() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult ready = service.upload(jpeg(owner, new byte[]{1, 2, 3}));
        assertThat(service.getStatusForInternalCaller(ready.mediaId())).isEqualTo(MediaStatus.READY);

        MediaFile pending = MediaFile.create(owner, "bucket", "media/" + owner + "/y.jpg",
                "image/jpeg", 10, "checksum-pending2", null, NOW);
        mediaFiles.save(pending);
        assertThat(service.getStatusForInternalCaller(pending.id())).isEqualTo(MediaStatus.PENDING_SCAN);

        assertThatThrownBy(() -> service.getStatusForInternalCaller(UUID.randomUUID()))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void internalAttachmentStatusRequiresOwnerAndPreservesLifecycleState() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult ready = service.upload(jpeg(owner, new byte[]{1, 2, 3}));
        assertThat(service.getStatusForInternalAttachment(ready.mediaId(), owner)).isEqualTo(MediaStatus.READY);

        assertThatThrownBy(() -> service.getStatusForInternalAttachment(ready.mediaId(), UUID.randomUUID()))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);

        MediaFile pending = MediaFile.create(owner, "bucket", "media/" + owner + "/pending.jpg",
                "image/jpeg", 10, "checksum-pending-owner", null, NOW);
        mediaFiles.save(pending);
        assertThat(service.getStatusForInternalAttachment(pending.id(), owner)).isEqualTo(MediaStatus.PENDING_SCAN);

        service.delete(ready.mediaId(), owner);
        assertThatThrownBy(() -> service.getStatusForInternalAttachment(ready.mediaId(), owner))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void nonOwnerCannotObtainAccessUrl() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));

        assertThatThrownBy(() -> service.createAccessUrl(result.mediaId(), UUID.randomUUID(), false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
        assertThat(storage.presignedKeys).isEmpty();
    }

    @Test
    void moderatorCanObtainAccessUrl() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 2, 3}));

        MediaAccessUrl accessUrl = service.createAccessUrl(result.mediaId(), UUID.randomUUID(), true);

        assertThat(accessUrl.url()).isNotBlank();
    }

    @Test
    void deleteRejectsNonOwnerAndSoftDeletesForOwner() {
        UUID owner = UUID.randomUUID();
        UUID otherUser = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{4, 5, 6}));
        String objectKey = mediaFiles.findById(result.mediaId()).orElseThrow().objectKey();

        // A non-owner gets the answer of an unknown id, like on the read paths: no existence probe.
        Throwable unknownId = catchThrowable(() -> service.delete(UUID.randomUUID(), otherUser));
        assertThatThrownBy(() -> service.delete(result.mediaId(), otherUser))
                .isInstanceOf(MediaException.class)
                .hasMessage(unknownId.getMessage())
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
        assertThat(mediaFiles.byId.get(result.mediaId()).status()).isEqualTo(MediaStatus.READY);
        assertThat(storage.deleteAttempts).isZero();

        service.delete(result.mediaId(), owner);

        // Soft-deleted: no longer retrievable, object removed from storage.
        assertThat(mediaFiles.byId.get(result.mediaId()).status()).isEqualTo(MediaStatus.DELETED);
        assertThat(storage.objects).doesNotContainKey(objectKey);
        assertThat(storage.deleted).contains(objectKey);
        assertThatThrownBy(() -> service.getMetadata(result.mediaId(), owner, false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void deleteRemovesTheStoredObjectOnlyOnceTheSoftDeleteCommitted() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{61, 61, 61}));
        String objectKey = mediaFiles.byId.get(uploaded.mediaId()).objectKey();

        transactions.executeWithoutResult(status -> {
            service.delete(uploaded.mediaId(), owner);
            assertThat(storage.deleteAttempts).as("storage deletes before the soft delete committed").isZero();
        });

        assertThat(storage.objects).doesNotContainKey(objectKey);
        assertThat(storage.deleted).containsExactly(objectKey);
    }

    @Test
    void deleteKeepsTheStoredObjectWhenItsTransactionFailsToCommit() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{62, 62, 62}));
        String objectKey = mediaFiles.byId.get(uploaded.mediaId()).objectKey();
        transactionManager.commitFailure = new TransactionSystemException("Could not commit JPA transaction");

        assertThatThrownBy(() -> transactions.executeWithoutResult(
                status -> service.delete(uploaded.mediaId(), owner)))
                .isSameAs(transactionManager.commitFailure);

        // The row stays READY in the database, so its object must stay too.
        assertThat(storage.objects).containsKey(objectKey);
        assertThat(storage.deleteAttempts).isZero();
    }

    @Test
    void deleteKeepsTheStoredObjectWhenItsTransactionRollsBack() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{63, 63, 63}));
        String objectKey = mediaFiles.byId.get(uploaded.mediaId()).objectKey();
        RuntimeException laterFailure = new IllegalStateException("a later step of the transaction failed");

        assertThatThrownBy(() -> transactions.executeWithoutResult(status -> {
            service.delete(uploaded.mediaId(), owner);
            throw laterFailure;
        })).isSameAs(laterFailure);

        assertThat(storage.objects).containsKey(objectKey);
        assertThat(storage.deleteAttempts).isZero();
    }

    @Test
    void aFailedObjectRemovalDoesNotFailTheCommittedDelete() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{64, 64, 64}));
        storage.deleteFailure = new IllegalStateException("store unavailable");

        transactions.executeWithoutResult(status -> service.delete(uploaded.mediaId(), owner));

        // Best effort: the delete stands; the deleted row still names the object, and an account
        // erasure removes what every row names, whatever its status.
        assertThat(storage.deleteAttempts).isEqualTo(1);
        assertThat(mediaFiles.byId.get(uploaded.mediaId()).isDeleted()).isTrue();
    }

    @Test
    void claimedRegionUpdateByANonOwnerIsAnsweredLikeAnUnknownMedia() {
        UUID owner = UUID.randomUUID();
        UUID otherUser = UUID.randomUUID();
        MediaUploadResult uploaded = service.upload(jpeg(owner, new byte[]{65, 65, 65}));
        ClaimedRegion region = new ClaimedRegion(0.1, 0.1, 0.5, 0.5);

        Throwable unknownId = catchThrowable(() -> service.setClaimedRegion(
                new SetClaimedRegionCommand(UUID.randomUUID(), otherUser, region)));
        assertThatThrownBy(() -> service.setClaimedRegion(
                new SetClaimedRegionCommand(uploaded.mediaId(), otherUser, region)))
                .isInstanceOf(MediaException.class)
                .hasMessage(unknownId.getMessage())
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
        assertThat(mediaFiles.byId.get(uploaded.mediaId()).claimedRegion()).isNull();
    }

    @Test
    void ownerCanReadValidationResults() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 1, 1}));

        List<MediaValidationResult> results = service.getValidationResults(result.mediaId(), owner, false);

        assertThat(results).hasSize(4);
        assertThat(results).allMatch(r -> r.result() == MediaValidationOutcome.PASSED);
    }

    @Test
    void normalNonOwnerCannotReadValidationResults() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 1, 1}));

        assertThatThrownBy(() -> service.getValidationResults(result.mediaId(), UUID.randomUUID(), false))
                .isInstanceOf(MediaException.class)
                .extracting(e -> ((MediaException) e).errorCode())
                .isEqualTo(MediaErrorCode.MEDIA_NOT_FOUND);
    }

    @Test
    void moderatorCanReadValidationResults() {
        UUID owner = UUID.randomUUID();
        MediaUploadResult result = service.upload(jpeg(owner, new byte[]{1, 1, 1}));

        List<MediaValidationResult> results =
                service.getValidationResults(result.mediaId(), UUID.randomUUID(), true);

        assertThat(results).hasSize(4);
    }

    // --- Small copy -------------------------------------------------------

    @Test
    void aPhotoLargerThanTheSmallCopyIsStoredWithOneBesideIt() throws IOException {
        UUID owner = UUID.randomUUID();

        MediaUploadResult result = service.upload(photo(owner, 900, 600));

        MediaFile media = mediaFiles.byId.get(result.mediaId());
        assertThat(media.smallObjectKey()).isNotNull().isNotEqualTo(media.objectKey())
                .startsWith(folderOf(media.objectKey()));
        BufferedImage small = ImageIO.read(new java.io.ByteArrayInputStream(storage.objects.get(media.smallObjectKey())));
        assertThat(small.getWidth()).isEqualTo(512);
        assertThat(small.getHeight()).isEqualTo(341);
        assertThat(objectWrites.events).containsExactly(
                "pending " + media.objectKey() + " stored=false", "pending " + media.smallObjectKey() + " stored=false",
                "applied", "applied", "forgetWithCaller");
        // An earlier media-service erases the photo by its row and the small copy only by this write.
        assertThat(objectWrites.states).containsOnly(Map.entry(objectWrites.writeOf(media.smallObjectKey()), "APPLIED"));
    }

    @Test
    void aPhotoNoLargerThanTheSmallCopyIsStoredAlone() {
        MediaUploadResult result = service.upload(jpeg(UUID.randomUUID(), new byte[]{91, 91, 91}));

        assertThat(mediaFiles.byId.get(result.mediaId()).smallObjectKey()).isNull();
        assertThat(storage.objects).hasSize(1);
    }

    @Test
    void theSmallCopyIsServedWhenAskedForAndTheOriginalOtherwise() {
        UUID owner = UUID.randomUUID();
        MediaFile media = mediaFiles.byId.get(service.upload(photo(owner, 900, 600)).mediaId());

        MediaAccessUrl small = service.createAccessUrl(media.id(), owner, false, MediaVariant.SMALL);
        MediaAccessUrl original = service.createAccessUrl(media.id(), owner, false);
        MediaAccessUrl internalSmall = service.createAccessUrlForInternalCaller(media.id(), MediaVariant.SMALL);

        assertThat(small.variant()).isEqualTo(MediaVariant.SMALL);
        assertThat(original.variant()).isEqualTo(MediaVariant.ORIGINAL);
        assertThat(internalSmall.variant()).isEqualTo(MediaVariant.SMALL);
        assertThat(storage.presignedKeys).containsExactly(
                media.smallObjectKey(), media.objectKey(), media.smallObjectKey());
    }

    /** Media stored before small copies existed have none: a request for one is answered with the original. */
    @Test
    void mediaWithoutASmallCopyServeTheOriginalWhenTheSmallOneIsAskedFor() {
        UUID owner = UUID.randomUUID();
        MediaFile earlier = MediaFile.create(owner, "bucket", "media/" + owner + "/earlier.jpg", "image/jpeg",
                10, "checksum-of-an-earlier-upload", null, NOW);
        earlier.markReady(NOW);
        mediaFiles.save(earlier);

        MediaAccessUrl url = service.createAccessUrl(earlier.id(), owner, false, MediaVariant.SMALL);
        MediaAccessUrl internal = service.createAccessUrlForInternalCaller(earlier.id(), MediaVariant.SMALL);

        assertThat(url.variant()).isEqualTo(MediaVariant.ORIGINAL);
        assertThat(internal.variant()).isEqualTo(MediaVariant.ORIGINAL);
        assertThat(storage.presignedKeys).containsExactly(earlier.objectKey(), earlier.objectKey());
    }

    /**
     * Every request within a fifth of the ttl gets the URL signed at the start of that window, so
     * a browser cache keyed by URL can hit; each URL still has at least four fifths of the ttl left.
     */
    @Test
    void accessUrlsHandedOutWithinOneWindowAreTheSameAndStillLongValid() {
        MutableClock clock = new MutableClock(NOW.plusSeconds(5));
        MediaApplicationService service = serviceWith(0, clock);
        UUID owner = UUID.randomUUID();
        UUID mediaId = service.upload(photo(owner, 900, 600)).mediaId();

        MediaAccessUrl first = service.createAccessUrl(mediaId, owner, false, MediaVariant.SMALL);
        clock.advance(Duration.ofSeconds(50));
        MediaAccessUrl later = service.createAccessUrl(mediaId, owner, false, MediaVariant.SMALL);
        clock.advance(Duration.ofSeconds(10));
        MediaAccessUrl nextWindow = service.createAccessUrl(mediaId, owner, false, MediaVariant.SMALL);

        assertThat(later.url()).isEqualTo(first.url());
        assertThat(later.expiresAt()).isEqualTo(first.expiresAt()).isEqualTo(NOW.plus(ACCESS_URL_TTL));
        assertThat(Duration.between(NOW.plusSeconds(55), later.expiresAt()))
                .isGreaterThanOrEqualTo(ACCESS_URL_TTL.multipliedBy(4).dividedBy(5));
        assertThat(nextWindow.url()).isNotEqualTo(first.url());
        assertThat(nextWindow.expiresAt()).isEqualTo(NOW.plusSeconds(60).plus(ACCESS_URL_TTL));
    }

    @Test
    void deletingAPhotoRemovesItsSmallCopyToo() {
        UUID owner = UUID.randomUUID();
        MediaFile media = mediaFiles.byId.get(service.upload(photo(owner, 900, 600)).mediaId());

        transactions.executeWithoutResult(status -> service.delete(media.id(), owner));

        assertThat(storage.deleted).containsExactlyInAnyOrder(media.objectKey(), media.smallObjectKey());
        assertThat(storage.objects).isEmpty();
    }

    @Test
    void theCleanupOfAFailedUploadRemovesTheSmallCopyToo() {
        UUID owner = UUID.randomUUID();
        outbox.appendFailure = new IllegalStateException("outbox append failed");

        assertThatThrownBy(() -> service.upload(photo(owner, 900, 600))).isSameAs(outbox.appendFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleted).hasSize(2).containsExactlyInAnyOrderElementsOf(objectWrites.writes.keySet());
        assertThat(objectWrites.states).isEmpty();
        assertThat(cleanupAttempts()).isEqualTo(1.0);
        assertThat(cleanupFailures()).isZero();
    }

    @Test
    void aSmallCopyThatCannotBeStoredFailsTheUploadAndKeepsAWriteOfUnknownOutcomeRecorded() {
        UUID owner = UUID.randomUUID();
        storage.smallStoreFailure = new IllegalStateException("timeout; the store may still apply it");

        assertThatThrownBy(() -> service.upload(photo(owner, 900, 600))).isSameAs(storage.smallStoreFailure);

        assertThat(mediaFiles.byId).isEmpty();
        assertThat(storage.objects).isEmpty();
        assertThat(storage.deleted).singleElement().satisfies(key -> assertThat(key).doesNotContain("-small"));
        assertThat(objectWrites.states.values()).containsExactly("PENDING");
    }

    @Test
    void aSmallCopyTheStoreRefusedLeavesNoWriteRecorded() {
        UUID owner = UUID.randomUUID();
        storage.smallStoreFailure = new MediaStoragePort.WriteNotAppliedException("rejected", null);

        assertThatThrownBy(() -> service.upload(photo(owner, 900, 600))).isSameAs(storage.smallStoreFailure);

        assertThat(storage.objects).isEmpty();
        assertThat(objectWrites.states).isEmpty();
    }

    @Test
    void aPhotoWriteOfUnknownOutcomeForgetsTheSmallCopyThatWasNeverSent() {
        UUID owner = UUID.randomUUID();
        storage.storeFailure = new IllegalStateException("timeout; the store may still apply it");

        assertThatThrownBy(() -> service.upload(photo(owner, 900, 600))).isSameAs(storage.storeFailure);

        assertThat(objectWrites.states.values()).containsExactly("PENDING");
        assertThat(objectWrites.events).filteredOn(event -> event.startsWith("pending "))
                .first().satisfies(event -> assertThat(event).doesNotContain("-small"));
    }

    private static UploadMediaCommand photo(UUID owner, int width, int height) {
        return new UploadMediaCommand(owner, "image/jpeg", TestImages.photoJpeg(width, height));
    }

    private void assertRejectedEvent(MediaValidationType expectedType) {
        assertThat(outbox.events).filteredOn(e -> e instanceof MediaRejectedEvent)
                .singleElement()
                .satisfies(e -> assertThat(((MediaRejectedEvent) e).validationType()).isEqualTo(expectedType));
    }

    private double cleanupAttempts() {
        return meterRegistry.get("parkio.media.upload.orphan_cleanup_attempts").counter().count();
    }

    private double cleanupFailures() {
        return meterRegistry.get("parkio.media.upload.orphan_cleanup_failures").counter().count();
    }

    private static byte[] jpegBytes(int width, int height, int seed) {
        return writeImage("jpeg", image(width, height, seed));
    }

    private static byte[] pngBytes(int width, int height) {
        return writeImage("png", image(width, height, 17));
    }

    private static BufferedImage image(int width, int height, int seed) {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = image.createGraphics();
        try {
            graphics.setColor(new Color(seed | 0xFF000000));
            graphics.fillRect(0, 0, width, height);
            graphics.setColor(Color.WHITE);
            graphics.drawLine(0, 0, width - 1, height - 1);
        } finally {
            graphics.dispose();
        }
        return image;
    }

    private static byte[] writeImage(String format, BufferedImage image) {
        try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (!ImageIO.write(image, format, out)) {
                throw new IllegalStateException("No ImageIO writer for " + format);
            }
            return out.toByteArray();
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static byte[] jpegWithExifGpsMetadata() {
        byte[] jpeg = jpegBytes(16, 16, 42);
        byte[] payload = "Exif\0\0GPS secret-device".getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        int segmentLength = payload.length + 2;
        byte[] output = new byte[jpeg.length + payload.length + 4];
        output[0] = (byte) 0xFF;
        output[1] = (byte) 0xD8;
        output[2] = (byte) 0xFF;
        output[3] = (byte) 0xE1;
        output[4] = (byte) ((segmentLength >>> 8) & 0xFF);
        output[5] = (byte) (segmentLength & 0xFF);
        System.arraycopy(payload, 0, output, 6, payload.length);
        System.arraycopy(jpeg, 2, output, payload.length + 6, jpeg.length - 2);
        return output;
    }

    private static byte[] pngWithTextMetadata(String keyword, String value) {
        byte[] png = pngBytes(16, 16);
        byte[] text = (keyword + '\0' + value).getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        byte[] chunk = pngChunk("tEXt", text);
        byte[] output = new byte[png.length + chunk.length];
        int insertAt = PNG_MAGIC.length + 25;
        System.arraycopy(png, 0, output, 0, insertAt);
        System.arraycopy(chunk, 0, output, insertAt, chunk.length);
        System.arraycopy(png, insertAt, output, insertAt + chunk.length, png.length - insertAt);
        return output;
    }

    private static byte[] pngChunk(String type, byte[] data) {
        byte[] typeBytes = type.getBytes(java.nio.charset.StandardCharsets.ISO_8859_1);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write((data.length >>> 24) & 0xFF);
        out.write((data.length >>> 16) & 0xFF);
        out.write((data.length >>> 8) & 0xFF);
        out.write(data.length & 0xFF);
        out.writeBytes(typeBytes);
        out.writeBytes(data);
        CRC32 crc = new CRC32();
        crc.update(typeBytes);
        crc.update(data);
        long value = crc.getValue();
        out.write((int) ((value >>> 24) & 0xFF));
        out.write((int) ((value >>> 16) & 0xFF));
        out.write((int) ((value >>> 8) & 0xFF));
        out.write((int) (value & 0xFF));
        return out.toByteArray();
    }

    private static String asAscii(byte[] bytes) {
        return new String(bytes, java.nio.charset.StandardCharsets.ISO_8859_1);
    }

    // --- Fakes -----------------------------------------------------------

    private static final class FakeMediaFileRepository implements MediaFileRepository {
        private final Map<UUID, MediaFile> byId = new HashMap<>();
        private RuntimeException saveFailure;

        @Override
        public MediaFile save(MediaFile media) {
            if (saveFailure != null) {
                throw saveFailure;
            }
            byId.put(media.id(), media);
            return media;
        }

        @Override
        public Optional<MediaFile> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<MediaFile> findLiveDuplicateForUpload(UUID ownerUserId, String checksum) {
            return byId.values().stream().filter(m -> m.isOwnedBy(ownerUserId)
                    && m.checksum().equals(checksum) && !m.isDeleted()).findFirst();
        }

        @Override
        public Optional<Instant> findUploadFillingLimit(UUID ownerUserId, Instant since, int limit) {
            return byId.values().stream()
                    .filter(m -> m.isOwnedBy(ownerUserId) && m.createdAt().isAfter(since))
                    .map(MediaFile::createdAt)
                    .sorted(Comparator.reverseOrder())
                    .skip(limit - 1L)
                    .findFirst();
        }
    }

    private static final class FakeMediaValidationResultRepository implements MediaValidationResultRepository {
        private final List<MediaValidationResult> all = new ArrayList<>();
        private RuntimeException saveFailure;

        @Override
        public MediaValidationResult save(MediaValidationResult result) {
            if (saveFailure != null) {
                throw saveFailure;
            }
            all.add(result);
            return result;
        }

        @Override
        public List<MediaValidationResult> findByMediaId(UUID mediaId) {
            return all.stream().filter(r -> r.mediaId().equals(mediaId)).toList();
        }
    }

    private static final class FakeMediaStoragePort implements MediaStoragePort {
        private final Map<String, byte[]> objects = new HashMap<>();
        private final List<String> deleted = new ArrayList<>();
        private final List<String> presignedKeys = new ArrayList<>();
        private final List<Instant> signedAt = new ArrayList<>();
        private RuntimeException storeFailure;
        private RuntimeException smallStoreFailure;
        private RuntimeException deleteFailure;
        private int deleteAttempts;

        @Override
        public StoredObject store(String objectKey, byte[] content, String contentType) {
            if (storeFailure != null) {
                throw storeFailure;
            }
            if (smallStoreFailure != null && objectKey.contains("-small")) {
                throw smallStoreFailure;
            }
            objects.put(objectKey, content);
            return new StoredObject("test-bucket", objectKey);
        }

        @Override
        public void delete(String objectKey) {
            deleteAttempts++;
            if (deleteFailure != null) {
                throw deleteFailure;
            }
            objects.remove(objectKey);
            deleted.add(objectKey);
        }

        @Override
        public byte[] load(String objectKey) {
            byte[] content = objects.get(objectKey);
            if (content == null) {
                throw new IllegalStateException("no stored object for key");
            }
            return content;
        }

        @Override
        public String generatePresignedGetUrl(String objectKey, Instant signedAt, Duration ttl) {
            presignedKeys.add(objectKey);
            this.signedAt.add(signedAt);
            return "https://signed.example/" + objectKey + "?ttl=" + ttl + "&signedAt=" + signedAt;
        }

        // Account erasure only (MediaObjectErasureWorker); MediaApplicationService never calls these.
        @Override
        public List<StoredVersion> versionsOf(String bucket, String objectKey) {
            throw new UnsupportedOperationException("account erasure only");
        }

        @Override
        public List<StoredVersion> versionsUnder(String prefix) {
            throw new UnsupportedOperationException("account erasure only");
        }

        @Override
        public void removeVersion(StoredVersion version) {
            throw new UnsupportedOperationException("account erasure only");
        }
    }

    /** Records the calls; "stored" tells whether the object already existed when the write was recorded. */
    private final class FakeObjectWriteLedger implements ObjectWriteLedger {
        private final List<String> events = new ArrayList<>();
        private final Map<UUID, String> states = new HashMap<>();
        /** Every write ever recorded, by object key. */
        private final Map<String, UUID> writes = new HashMap<>();

        private UUID writeOf(String objectKey) {
            return writes.get(objectKey);
        }

        @Override
        public UUID recordPending(UUID ownerUserId, String objectKey) {
            UUID writeId = UUID.randomUUID();
            writes.put(objectKey, writeId);
            states.put(writeId, "PENDING");
            events.add("pending " + objectKey + " stored=" + storage.objects.containsKey(objectKey));
            return writeId;
        }

        @Override
        public void markApplied(UUID writeId) {
            states.put(writeId, "APPLIED");
            events.add("applied");
        }

        @Override
        public void forgetNow(UUID writeId) {
            states.remove(writeId);
            events.add("forgetNow");
        }

        @Override
        public void forgetWithCaller(UUID writeId) {
            states.remove(writeId);
            events.add("forgetWithCaller");
        }
    }

    private static final class FakeMediaOwnerFence implements MediaOwnerFence {
        private final List<UUID> admitted = new ArrayList<>();
        private final Set<UUID> erased = new java.util.HashSet<>();

        @Override
        public boolean admitWrite(UUID ownerUserId) {
            admitted.add(ownerUserId);
            return !erased.contains(ownerUserId);
        }

        @Override
        public void holdForErasure(UUID ownerUserId) {
            throw new UnsupportedOperationException("account erasure only");
        }
    }

    private static final class FakeMediaScanner implements MediaScanner {
        private int scanCount;
        private boolean unavailable;
        private ScanReport verdict = ScanReport.ofClean();

        @Override
        public ScanReport scan(byte[] content) {
            scanCount++;
            lastContent = content;
            if (unavailable) {
                throw new MediaScannerUnavailableException("scanner down (test)");
            }
            return verdict;
        }

        private byte[] lastContent;
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<MediaEvent> events = new ArrayList<>();
        private RuntimeException appendFailure;

        @Override
        public void append(MediaEvent event) {
            if (appendFailure != null) {
                throw appendFailure;
            }
            events.add(event);
        }
    }

    /**
     * Spring's commit, rollback and synchronization processing without a resource; the commit can
     * be made to fail, as when the database refuses it.
     */
    private static final class FakeTransactionManager extends AbstractPlatformTransactionManager {
        private RuntimeException commitFailure;

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
            if (commitFailure != null) {
                throw commitFailure;
            }
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
        }
    }
}
