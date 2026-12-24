package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;

import com.parkio.media.application.command.SetClaimedRegionCommand;
import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.port.MediaAttachments;
import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import com.parkio.media.domain.ClaimedRegion;
import com.parkio.media.testsupport.TestImages;
import io.minio.BucketExistsArgs;
import io.minio.ListObjectsArgs;
import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.Result;
import io.minio.messages.Item;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The unattached-photo clean-up and the spot attachment marks on real PostgreSQL (Flyway, V22) and a
 * versioned MinIO bucket, with parking-service's answer stubbed. A run withdraws; a later run, past the
 * removal grace, asks again and removes every version of the photo and of its small copy and then the
 * row; every case that must keep the photo is pinned with dry-run off.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class UnattachedMediaCleanupPostgresMinioIT {

    private static final String ACCESS_KEY = "parkio-test";
    private static final String SECRET_KEY = "parkio-test-secret";
    private static final String BUCKET = "parkio-media-unattached-it";
    private static final Duration RETENTION = Duration.ofDays(3);
    private static final Duration GRACE = Duration.ofHours(24);

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @Container
    static final GenericContainer<?> MINIO =
            new GenericContainer<>(DockerImageName.parse(
                    // RELEASE.2026-12-21T00-09-29Z; same publisher digest as CI Compose.
                    "ghcr.io/adberilgen35/parkio/minio-server@sha256:6d6262049c4d86f097e9c24275a0b6bff6e41198ba9902c7856a5fbb32de751b"))
                    .withEnv("MINIO_ROOT_USER", ACCESS_KEY)
                    .withEnv("MINIO_ROOT_PASSWORD", SECRET_KEY)
                    .withCommand("server", "/data")
                    .withExposedPorts(9000)
                    .waitingFor(Wait.forHttp("/minio/health/cluster").forPort(9000));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.media.storage.bucket", () -> BUCKET);
        registry.add("parkio.media.storage.endpoint",
                () -> "http://" + MINIO.getHost() + ":" + MINIO.getMappedPort(9000));
        registry.add("parkio.media.storage.public-endpoint",
                () -> "http://localhost:" + MINIO.getMappedPort(9000));
        registry.add("parkio.media.storage.access-key", () -> ACCESS_KEY);
        registry.add("parkio.media.storage.secret-key", () -> SECRET_KEY);
        registry.add("parkio.media.storage.region", () -> "us-east-1");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Autowired private MediaApplicationService media;
    @Autowired private MediaAttachments attachments;
    @Autowired private UnattachedMediaStore store;
    @Autowired private MediaOwnerFence fence;
    @Autowired private MediaStoragePort storage;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private Clock clock;
    @Autowired private MinioClient minio;
    @Autowired private JdbcTemplate jdbc;
    @MockitoBean private SpotMediaUsage usage;

    private static final AtomicInteger SEED = new AtomicInteger(0x2A1100);

    @BeforeEach
    void setUp() throws Exception {
        if (!minio.bucketExists(BucketExistsArgs.builder().bucket(BUCKET).build())) {
            minio.makeBucket(MakeBucketArgs.builder().bucket(BUCKET).build());
        }
        // Earlier tests' photos must not be candidates of this one.
        jdbc.update("UPDATE media_files SET attached_spot_id = ? WHERE attached_spot_id IS NULL", UUID.randomUUID());
        // ... and their withdrawn photos must not be removed by this one.
        jdbc.update("UPDATE media_files SET unattached_expired_at = NULL, spot_deleted_at = NULL"
                + " WHERE unattached_expired_at IS NOT NULL OR spot_deleted_at IS NOT NULL");
        reset(usage);
        when(usage.inUse(any())).thenReturn(Set.of());
    }

    private UnattachedMediaCleanup cleanup() {
        return new UnattachedMediaCleanup(store, usage, fence, storage, transactionManager, clock, RETENTION, GRACE,
                100, 50);
    }

    /** Withdraws, moves every withdrawal past the grace, then runs the removing step. */
    private UnattachedMediaCleanup.Report withdrawThenRemove() {
        cleanup().run(false);
        pastTheGrace();
        return cleanup().run(false);
    }

    private void pastTheGrace() {
        jdbc.update("UPDATE media_files SET unattached_expired_at = unattached_expired_at - INTERVAL '25 hours'"
                + " WHERE unattached_expired_at IS NOT NULL");
    }

    @Test
    void anUnusedOldPhotoLosesEveryVersionOfBothObjectsAndItsRows() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));
        assertThat(photo.smallKey).isNotNull();
        assertThat(versions(photo.objectKey)).isNotEmpty();

        UnattachedMediaCleanup.Report first = cleanup().run(false);
        assertThat(first.withdrawn()).isEqualTo(1);
        assertThat(first.removed()).isZero();
        assertThat(versions(photo.objectKey)).isNotEmpty();
        pastTheGrace();
        UnattachedMediaCleanup.Report report = cleanup().run(false);

        assertThat(report.removed()).isEqualTo(1);
        assertThat(versions(photo.objectKey)).isEmpty();
        assertThat(versions(photo.smallKey)).isEmpty();
        assertThat(rowCount(photo.id)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM media_validation_results WHERE media_id = ?",
                Integer.class, photo.id)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM media_object_writes WHERE object_key IN (?, ?)",
                Integer.class, photo.objectKey, photo.smallKey)).isZero();
    }

    @Test
    void anOldPhotoWithoutAMarkThatParkingSaysASpotUsesIsNeverDeleted() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(60));
        when(usage.inUse(any())).thenReturn(Set.of(photo.id));

        withdrawThenRemove();

        assertReadyWithObjects(photo);
    }

    @Test
    void dryRunCountsButKeepsEverything() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));

        UnattachedMediaCleanup.Report report = cleanup().run(true);

        assertThat(report.notInUse()).isEqualTo(1);
        assertReadyWithObjects(photo);
    }

    @Test
    void anUnreachableParkingServiceKeepsEverything() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));
        when(usage.inUse(any())).thenThrow(new SpotMediaUsage.UsageUnknownException("unreachable"));

        UnattachedMediaCleanup.Report report = withdrawThenRemove();

        assertThat(report.usageUnknown()).isEqualTo(1);
        assertReadyWithObjects(photo);
    }

    @Test
    void aPhotoYoungerThanTheRetentionIsKept() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(2));

        withdrawThenRemove();

        assertReadyWithObjects(photo);
    }

    @Test
    void anOwnerBeingErasedIsLeftToTheErasure() {
        UUID owner = UUID.randomUUID();
        Photo photo = oldPhoto(owner, Duration.ofDays(4));
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, now())", owner);

        withdrawThenRemove();

        assertReadyWithObjects(photo);
    }

    @Test
    void anAttachedPhotoIsNoCandidateAndAnOwnerSaveDoesNotClearTheMark() {
        UUID owner = UUID.randomUUID();
        Photo photo = oldPhoto(owner, Duration.ofDays(10));
        UUID spot = UUID.randomUUID();
        assertThat(attachments.attach(UUID.randomUUID(), photo.id, spot, Instant.now())).isTrue();
        media.setClaimedRegion(new SetClaimedRegionCommand(photo.id, owner, new ClaimedRegion(0.1, 0.1, 0.5, 0.5)));

        UnattachedMediaCleanup.Report report = cleanup().run(false);

        assertThat(report.candidates()).isZero();
        assertThat(jdbc.queryForObject("SELECT attached_spot_id FROM media_files WHERE id = ?", UUID.class, photo.id))
                .isEqualTo(spot);
        assertReadyWithObjects(photo);
    }

    @Test
    void aReleaseFreesThePhotoOnlyFromTheSpotHoldingItAndEventsApplyOnce() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(10));
        UUID firstSpot = UUID.randomUUID();
        UUID secondSpot = UUID.randomUUID();
        Instant t0 = Instant.now().minus(Duration.ofDays(9));
        UUID attachEvent = UUID.randomUUID();

        assertThat(attachments.attach(attachEvent, photo.id, firstSpot, t0)).isTrue();
        assertThat(attachments.attach(attachEvent, photo.id, firstSpot, t0)).isFalse();
        attachments.release(UUID.randomUUID(), photo.id, firstSpot, t0.plus(Duration.ofHours(1)));
        attachments.attach(UUID.randomUUID(), photo.id, secondSpot, t0.plus(Duration.ofHours(2)));
        // A late release of the first spot does not free the photo the second spot holds.
        attachments.release(UUID.randomUUID(), photo.id, firstSpot, t0.plus(Duration.ofHours(3)));
        // A late attach older than the row's state changes nothing.
        attachments.attach(UUID.randomUUID(), photo.id, firstSpot, t0.minus(Duration.ofHours(1)));

        assertThat(jdbc.queryForObject("SELECT attached_spot_id FROM media_files WHERE id = ?", UUID.class, photo.id))
                .isEqualTo(secondSpot);
        assertThat(cleanup().run(false).candidates()).isZero();
    }

    @Test
    void aPhotoReleasedLongAgoIsACandidateAgainButOneReleasedRecentlyIsNot() {
        Photo longAgo = oldPhoto(UUID.randomUUID(), Duration.ofDays(20));
        Photo recently = oldPhoto(UUID.randomUUID(), Duration.ofDays(20));
        Instant created = Instant.now().minus(Duration.ofDays(19));
        UUID spotA = UUID.randomUUID();
        UUID spotB = UUID.randomUUID();
        attachments.attach(UUID.randomUUID(), longAgo.id, spotA, created);
        attachments.release(UUID.randomUUID(), longAgo.id, spotA, Instant.now().minus(Duration.ofDays(10)));
        attachments.attach(UUID.randomUUID(), recently.id, spotB, created);
        attachments.release(UUID.randomUUID(), recently.id, spotB, Instant.now().minus(Duration.ofDays(1)));

        withdrawThenRemove();

        assertThat(rowCount(longAgo.id)).isZero();
        assertReadyWithObjects(recently);
    }

    @Test
    void aPhotoASpotTookAfterTheOwnerStoredItAgainStaysDeletedWithItsObjects() {
        UUID owner = UUID.randomUUID();
        byte[] image = TestImages.photoJpeg(1200, 900);
        UUID id = media.upload(new UploadMediaCommand(owner, "image/jpeg", image)).mediaId();
        age(id, Duration.ofDays(4));
        Photo photo = photo(id);
        AtomicInteger questions = new AtomicInteger();
        when(usage.inUse(any())).thenAnswer(invocation -> {
            if (questions.incrementAndGet() == 1) {
                return Set.of();
            }
            // While the photo is withdrawn the owner stores it again, and a spot takes the old id.
            media.upload(new UploadMediaCommand(owner, "image/jpeg", image));
            return Set.of(id);
        });

        UnattachedMediaCleanup.Report report = withdrawThenRemove();

        assertThat(report.restored()).isZero();
        assertThat(report.restoreConflicts()).isEqualTo(1);
        assertThat(report.removed()).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM media_files WHERE id = ?", String.class, id))
                .isEqualTo("DELETED");
        assertThat(jdbc.queryForObject("SELECT unattached_expired_at FROM media_files WHERE id = ?", Instant.class,
                id)).isNull();
        assertThat(versions(photo.objectKey)).isNotEmpty();

        // It goes with that spot, a year later: withdrawn since the event, so after the grace.
        reset(usage);
        when(usage.inUse(any())).thenReturn(Set.of());
        UUID spot = UUID.randomUUID();
        attachments.attach(UUID.randomUUID(), id, spot, Instant.now().minus(Duration.ofDays(366)));
        attachments.spotDeleted(UUID.randomUUID(), id, spot, Instant.now().minus(Duration.ofDays(2)));
        assertThat(cleanup().run(true).removed()).isZero();
        pastTheGrace();
        assertThat(cleanup().run(true).removed()).isEqualTo(1);
        assertThat(rowCount(id)).isZero();
        assertThat(versions(photo.objectKey)).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM media_files WHERE owner_user_id = ? AND status = 'READY'",
                Integer.class, owner)).isEqualTo(1);
    }

    /** Its files went when the owner deleted it; the row is the record of that and stays. */
    @Test
    void aPhotoTheOwnerDeletedAfterAFailedReviewIsNotTouchedWhenThatSpotIsDeleted() {
        UUID owner = UUID.randomUUID();
        Photo photo = oldPhoto(owner, Duration.ofDays(4));
        media.delete(photo.id, owner);

        attachments.spotDeleted(UUID.randomUUID(), photo.id, UUID.randomUUID(), Instant.now());
        cleanup().run(true);
        pastTheGrace();

        assertThat(cleanup().run(true).removed()).isZero();
        assertThat(rowCount(photo.id)).isEqualTo(1);
    }

    @Test
    void aSpotCommittedBetweenTheWithdrawalAndTheRemovalKeepsItsPhotoAndItIsServedAgain() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));
        AtomicInteger questions = new AtomicInteger();
        when(usage.inUse(any())).thenAnswer(invocation ->
                questions.incrementAndGet() == 1 ? Set.of() : Set.of(photo.id));

        UnattachedMediaCleanup.Report report = withdrawThenRemove();

        assertThat(report.restored()).isEqualTo(1);
        assertReadyWithObjects(photo);
        assertThat(media.getStatusForInternalCaller(photo.id).name()).isEqualTo("READY");
    }

    @Test
    void nothingIsRemovedBeforeTheGrace() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));

        cleanup().run(false);
        UnattachedMediaCleanup.Report second = cleanup().run(false);

        assertThat(second.removed()).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM media_files WHERE id = ?", String.class, photo.id))
                .isEqualTo("DELETED");
        assertThat(versions(photo.objectKey)).isNotEmpty();
    }

    @Test
    void aRemovalCutShortAfterTheObjectsWereDeletedIsFinishedAndNeverRestored() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));
        cleanup().run(false);
        pastTheGrace();
        // As if the previous run died after marking the row and deleting the objects.
        jdbc.update("UPDATE media_files SET unattached_removal_started_at = now() WHERE id = ?", photo.id);
        storage.delete(photo.objectKey);
        // Even an "in use" answer must not make it a ready row without objects.
        when(usage.inUse(any())).thenReturn(Set.of(photo.id));

        UnattachedMediaCleanup.Report report = cleanup().run(false);

        assertThat(report.restored()).isZero();
        assertThat(report.removed()).isEqualTo(1);
        assertThat(rowCount(photo.id)).isZero();
        assertThat(versions(photo.smallKey)).isEmpty();
    }

    @Test
    void aDeletedSpotsPhotoGoesWithEveryVersionWhileTheUnattachedCleanUpIsInDryRun() {
        UUID spot = UUID.randomUUID();
        Photo attached = oldPhoto(UUID.randomUUID(), Duration.ofHours(1));
        attachments.attach(UUID.randomUUID(), attached.id, spot, Instant.now().minus(Duration.ofMinutes(50)));
        Photo storedBeforeMarks = oldPhoto(UUID.randomUUID(), Duration.ofDays(400));
        Photo unattached = oldPhoto(UUID.randomUUID(), Duration.ofDays(4));
        UUID event = UUID.randomUUID();
        assertThat(attachments.spotDeleted(event, attached.id, spot, Instant.now())).isTrue();
        assertThat(attachments.spotDeleted(event, attached.id, spot, Instant.now())).isFalse();
        attachments.spotDeleted(UUID.randomUUID(), storedBeforeMarks.id, UUID.randomUUID(), Instant.now());

        assertThat(cleanup().run(true).ofDeletedSpots()).isEqualTo(2);
        assertThat(versions(attached.objectKey)).isNotEmpty();
        pastTheGrace();
        assertThat(cleanup().run(true).removed()).isEqualTo(2);

        assertThat(rowCount(attached.id) + rowCount(storedBeforeMarks.id)).isZero();
        assertThat(versions(attached.objectKey)).isEmpty();
        assertThat(versions(attached.smallKey)).isEmpty();
        assertThat(versions(storedBeforeMarks.objectKey)).isEmpty();
        assertReadyWithObjects(unattached);
    }

    @Test
    void aPhotoAnotherSpotHoldsOrTookAfterwardsIsNotTakenWithADeletedSpot() {
        UUID deletedSpot = UUID.randomUUID();
        Photo heldByAnother = oldPhoto(UUID.randomUUID(), Duration.ofDays(10));
        attachments.attach(UUID.randomUUID(), heldByAnother.id, UUID.randomUUID(), Instant.now());
        attachments.spotDeleted(UUID.randomUUID(), heldByAnother.id, deletedSpot, Instant.now());
        Photo takenAfterwards = oldPhoto(UUID.randomUUID(), Duration.ofDays(10));
        attachments.spotDeleted(UUID.randomUUID(), takenAfterwards.id, deletedSpot, Instant.now().minusSeconds(60));
        attachments.attach(UUID.randomUUID(), takenAfterwards.id, UUID.randomUUID(), Instant.now());

        assertThat(cleanup().run(true).ofDeletedSpots()).isZero();

        assertReadyWithObjects(heldByAnother);
        assertReadyWithObjects(takenAfterwards);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM media_files WHERE spot_deleted_at IS NOT NULL",
                Integer.class)).isZero();
    }

    @Test
    void aWithdrawnPhotoOfADeletedSpotThatIsUsedAfterAllIsServedAgainAndNotTakenTwice() {
        Photo photo = oldPhoto(UUID.randomUUID(), Duration.ofHours(1));
        attachments.spotDeleted(UUID.randomUUID(), photo.id, UUID.randomUUID(), Instant.now());
        cleanup().run(true);
        pastTheGrace();
        when(usage.inUse(any())).thenReturn(Set.of(photo.id));

        assertThat(cleanup().run(true).restored()).isEqualTo(1);
        when(usage.inUse(any())).thenReturn(Set.of());
        assertThat(cleanup().run(true).ofDeletedSpots()).isZero();

        assertReadyWithObjects(photo);
    }

    private record Photo(UUID id, String objectKey, String smallKey) {
    }

    private Photo oldPhoto(UUID owner, Duration age) {
        UUID id = media.upload(new UploadMediaCommand(owner, "image/jpeg",
                TestImages.jpeg(1200, 900, SEED.incrementAndGet()))).mediaId();
        age(id, age);
        return photo(id);
    }

    private void age(UUID id, Duration age) {
        jdbc.update("UPDATE media_files SET created_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minus(age)), id);
    }

    private Photo photo(UUID id) {
        return jdbc.queryForObject("SELECT object_key, small_object_key FROM media_files WHERE id = ?",
                (rs, n) -> new Photo(id, rs.getString(1), rs.getString(2)), id);
    }

    private int rowCount(UUID id) {
        return jdbc.queryForObject("SELECT count(*) FROM media_files WHERE id = ?", Integer.class, id);
    }

    private void assertReadyWithObjects(Photo photo) {
        assertThat(jdbc.queryForObject("SELECT status FROM media_files WHERE id = ?", String.class, photo.id))
                .isEqualTo("READY");
        assertThat(versions(photo.objectKey)).isNotEmpty();
        if (photo.smallKey != null) {
            assertThat(versions(photo.smallKey)).isNotEmpty();
        }
    }

    private List<String> versions(String key) {
        List<String> found = new ArrayList<>();
        try {
            for (Result<Item> result : minio.listObjects(ListObjectsArgs.builder().bucket(BUCKET).prefix(key)
                    .includeVersions(true).build())) {
                Item item = result.get();
                if (item.objectName().equals(key)) {
                    found.add(item.versionId());
                }
            }
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        return found;
    }
}
