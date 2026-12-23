package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;

import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.result.MediaUploadResult;
import com.parkio.media.domain.MediaStatus;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import com.parkio.media.infrastructure.storage.MinioMediaStorageAdapter;
import com.parkio.media.testsupport.TestImages;
import io.minio.BucketExistsArgs;
import io.minio.ListObjectsArgs;
import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.Result;
import io.minio.messages.Item;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * CL-F38c (owner decision B10e): duplicate detection is per owner and ignores deleted files. On
 * real PostgreSQL (Flyway) and MinIO, with synthetic images: another owner's identical file and
 * the owner's own deleted file do not block an upload; the owner's repeated upload of a live file
 * returns that file, also when both uploads run at once, and the database keeps at most one live
 * file per owner and checksum.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class MediaDuplicateChecksumScopePostgresMinioIT {

    private static final String ACCESS_KEY = "parkio-test";
    private static final String SECRET_KEY = "parkio-test-secret";
    private static final String BUCKET = "parkio-media-duplicate-scope-it";
    /** {@code parkio.media.upload.daily-limit}, at its default. */
    private static final int DAILY_LIMIT = 50;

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
    @Autowired private MinioClient minio;
    @Autowired private JdbcTemplate jdbc;
    @MockitoSpyBean private MinioMediaStorageAdapter storage;

    @BeforeEach
    void ensureBucketExists() throws Exception {
        if (!minio.bucketExists(BucketExistsArgs.builder().bucket(BUCKET).build())) {
            minio.makeBucket(MakeBucketArgs.builder().bucket(BUCKET).build());
        }
    }

    @Test
    void anotherOwnersIdenticalFileDoesNotBlockAnUpload() {
        byte[] image = TestImages.jpeg(32, 32, 0x3A7F21);
        UUID firstOwner = UUID.randomUUID();
        UUID secondOwner = UUID.randomUUID();
        media.upload(new UploadMediaCommand(firstOwner, "image/jpeg", image));

        MediaUploadResult second = media.upload(new UploadMediaCommand(secondOwner, "image/jpeg", image));

        assertThat(second.status()).isEqualTo(MediaStatus.READY);
        assertThat(checksumsOf(secondOwner)).isEqualTo(checksumsOf(firstOwner)).hasSize(1);
    }

    @Test
    void anOwnerMayUploadAFileAgainAfterDeletingIt() {
        byte[] image = TestImages.jpeg(32, 32, 0x1B2C3D);
        UUID owner = UUID.randomUUID();
        MediaUploadResult first = media.upload(new UploadMediaCommand(owner, "image/jpeg", image));
        media.delete(first.mediaId(), owner);

        MediaUploadResult again = media.upload(new UploadMediaCommand(owner, "image/jpeg", image));

        assertThat(again.status()).isEqualTo(MediaStatus.READY);
        assertThat(jdbc.queryForList("SELECT status FROM media_files WHERE owner_user_id = ?", String.class, owner))
                .containsExactlyInAnyOrder("DELETED", "READY");
        assertThat(checksumsOf(owner)).hasSize(1);
    }

    @Test
    void anOwnersRepeatedUploadReturnsTheSameMediaAndTheDatabaseKeepsOneLiveCopy() throws Exception {
        byte[] image = TestImages.jpeg(32, 32, 0x5E6F70);
        UUID owner = UUID.randomUUID();
        MediaUploadResult first = media.upload(new UploadMediaCommand(owner, "image/jpeg", image));

        MediaUploadResult again = media.upload(new UploadMediaCommand(owner, "image/jpeg", image));

        assertThat(again.mediaId()).isEqualTo(first.mediaId());
        assertThat(again.created()).isFalse();
        assertThat(objectsOf(owner)).hasSize(1);
        // The database itself refuses a second live row for this owner and checksum.
        assertThatThrownBy(() -> jdbc.update("""
                INSERT INTO media_files (id, owner_user_id, bucket_name, object_key, content_type, file_size,
                                         checksum, status)
                SELECT ?, owner_user_id, bucket_name, ?, content_type, file_size, checksum, 'READY'
                FROM media_files WHERE owner_user_id = ?
                """, UUID.randomUUID(), "media/" + owner + "/concurrent.jpg", owner))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM media_files WHERE owner_user_id = ?", Long.class, owner))
                .isOne();
    }

    /**
     * The second upload starts while the first has stored its object but not committed: it waits
     * for the first and gets the same media instead of failing on the unique index.
     */
    @Test
    void twoUploadsOfTheSamePhotoAtOnceGetTheSameMedia() throws Exception {
        byte[] image = TestImages.jpeg(32, 32, 0x7A8B9C);
        UUID owner = UUID.randomUUID();
        CountDownLatch firstStored = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        doAnswer(call -> {
            Object stored = call.callRealMethod();
            if (firstStored.getCount() == 1) {
                firstStored.countDown();
                release.await(60, TimeUnit.SECONDS);
            }
            return stored;
        }).when(storage).store(anyString(), any(), anyString());
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<MediaUploadResult> first = pool.submit(
                    () -> media.upload(new UploadMediaCommand(owner, "image/jpeg", image)));
            assertThat(firstStored.await(30, TimeUnit.SECONDS)).isTrue();
            Future<MediaUploadResult> second = pool.submit(
                    () -> media.upload(new UploadMediaCommand(owner, "image/jpeg", image)));
            assertThatThrownBy(() -> second.get(2, TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();

            assertThat(first.get(30, TimeUnit.SECONDS).created()).isTrue();
            assertThat(second.get(30, TimeUnit.SECONDS).created()).isFalse();
            assertThat(second.get().mediaId()).isEqualTo(first.get().mediaId());
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM media_files WHERE owner_user_id = ?", Long.class, owner))
                .isOne();
        assertThat(objectsOf(owner)).hasSize(1);
    }

    /**
     * One place is left under the daily limit and two different photos arrive at once. The second
     * starts while the first has stored its object but not committed: it waits for the first and
     * is then refused, instead of both taking the last place.
     */
    @Test
    void twoNewPhotosAtOnceCannotBothTakeTheLastPlaceUnderTheDailyLimit() throws Exception {
        UUID owner = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO media_files (id, owner_user_id, bucket_name, object_key, content_type, file_size,
                                         checksum, status)
                SELECT gen_random_uuid(), ?, ?, ? || n, 'image/jpeg', 1, 'earlier-upload-' || n, 'DELETED'
                FROM generate_series(1, ?) AS n
                """, owner, BUCKET, "media/" + owner + "/earlier-", DAILY_LIMIT - 1);
        CountDownLatch firstStored = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        doAnswer(call -> {
            Object stored = call.callRealMethod();
            if (firstStored.getCount() == 1) {
                firstStored.countDown();
                release.await(60, TimeUnit.SECONDS);
            }
            return stored;
        }).when(storage).store(anyString(), any(), anyString());
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<MediaUploadResult> first = pool.submit(() -> media.upload(
                    new UploadMediaCommand(owner, "image/jpeg", TestImages.jpeg(32, 32, 0x2D4E6F))));
            assertThat(firstStored.await(30, TimeUnit.SECONDS)).isTrue();
            Future<MediaUploadResult> second = pool.submit(() -> media.upload(
                    new UploadMediaCommand(owner, "image/jpeg", TestImages.jpeg(32, 32, 0x6F4E2D))));
            assertThatThrownBy(() -> second.get(2, TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();

            assertThat(first.get(30, TimeUnit.SECONDS).created()).isTrue();
            assertThatThrownBy(() -> second.get(30, TimeUnit.SECONDS))
                    .cause()
                    .isInstanceOf(MediaException.class)
                    .extracting(refusal -> ((MediaException) refusal).errorCode())
                    .isEqualTo(MediaErrorCode.MEDIA_QUOTA_EXCEEDED);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM media_files WHERE owner_user_id = ?", Long.class, owner))
                .isEqualTo(DAILY_LIMIT);
        assertThat(objectsOf(owner)).hasSize(1);
    }

    private List<String> objectsOf(UUID owner) throws Exception {
        List<String> objects = new ArrayList<>();
        for (Result<Item> object : minio.listObjects(ListObjectsArgs.builder().bucket(BUCKET)
                .prefix(MediaApplicationService.objectKeyPrefix(owner)).recursive(true).build())) {
            objects.add(object.get().objectName());
        }
        return objects;
    }

    private List<String> checksumsOf(UUID owner) {
        return jdbc.queryForList("SELECT DISTINCT checksum FROM media_files WHERE owner_user_id = ?", String.class,
                owner);
    }
}
