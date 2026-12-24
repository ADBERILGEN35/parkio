package com.parkio.media.infrastructure.storage;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.application.AccountErasureHandler;
import com.parkio.media.application.MediaApplicationService;
import com.parkio.media.application.MediaVariant;
import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.event.UserErasureRequestedEvent;
import com.parkio.media.application.port.MediaStoragePort.StoredObject;
import com.parkio.media.application.result.MediaAccessUrl;
import com.parkio.media.domain.MediaFile;
import com.parkio.media.infrastructure.persistence.jpa.MediaFileJpaRepository;
import com.parkio.media.infrastructure.persistence.mapper.MediaPersistenceMapper;
import com.parkio.media.testsupport.TestImages;
import io.minio.ListObjectsArgs;
import io.minio.MinioClient;
import io.minio.StatObjectArgs;
import io.minio.messages.Item;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class MediaInfrastructureIntegrationTest {

    private static final String ACCESS_KEY = "parkio-test";
    private static final String SECRET_KEY = "parkio-test-secret";
    private static final String BUCKET = "parkio-media-integration";
    private static final byte[] PNG = Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
                    + "YAAAAAYAAjCB0C8AAAAASUVORK5CYII=");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_media_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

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
    static void configureInfrastructure(DynamicPropertyRegistry registry) {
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
        registry.add("parkio.media.storage.access-key", () -> MediaStorageAccount.ACCESS_KEY);
        registry.add("parkio.media.storage.secret-key", () -> MediaStorageAccount.SECRET_KEY);
        registry.add("parkio.media.storage.region", () -> "us-east-1");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.gateway.internal-secret", () -> "test-only-parkio-gateway-internal-secret-0123456789");
        registry.add("parkio.auth.client.base-url", () -> "http://127.0.0.1:1");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Autowired
    private MinioMediaStorageAdapter storage;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private AccountErasureHandler erasureHandler;

    @Autowired
    private MediaFileJpaRepository mediaFiles;

    @Autowired
    private MediaApplicationService media;

    /** The root account: prepares and inspects the store, never used by the service. */
    private static MinioClient minio;

    @BeforeAll
    static void createBucketAndAccount() throws Exception {
        minio = MinioClient.builder().endpoint("http://" + MINIO.getHost() + ":" + MINIO.getMappedPort(9000))
                .credentials(ACCESS_KEY, SECRET_KEY).build();
        MediaStorageAccount.create(MINIO, BUCKET);
    }

    @Test
    void mediaFlywayMigrationsRunCleanlyOnPostgresql() {
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM flyway_schema_history WHERE success", Integer.class))
                .isGreaterThanOrEqualTo(13);
        assertThat(jdbc.queryForObject(
                """
                SELECT count(*) FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'erased_user_tombstones'
                """,
                Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                """
                SELECT count(*) FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'media_files'
                """,
                Integer.class))
                .isEqualTo(1);
    }

    @Test
    void storageAdapterUploadsAndDeletesObjectAgainstMinio() throws Exception {
        String objectKey = "integration/" + UUID.randomUUID() + ".png";

        StoredObject stored = storage.store(objectKey, PNG, "image/png");

        assertThat(stored.bucket()).isEqualTo(BUCKET);
        assertThat(stored.objectKey()).isEqualTo(objectKey);
        assertThat(minio.statObject(StatObjectArgs.builder()
                .bucket(BUCKET)
                .object(objectKey)
                .build()))
                .satisfies(stat -> {
                    assertThat(stat.size()).isEqualTo(PNG.length);
                    assertThat(stat.contentType()).isEqualTo("image/png");
                });

        assertThat(storage.load(objectKey)).isEqualTo(PNG);

        storage.delete(objectKey);

        assertThat(listObjectNames()).doesNotContain(objectKey);
    }

    @Test
    void storageAdapterGeneratesWorkingPresignedGetUrl() throws Exception {
        String objectKey = "integration/" + UUID.randomUUID() + ".png";
        storage.store(objectKey, PNG, "image/png");

        String url = storage.generatePresignedGetUrl(objectKey, Duration.ofMinutes(5));

        // Presigned URL uses the configured public endpoint host (not the internal one).
        assertThat(url).startsWith("http://localhost:" + MINIO.getMappedPort(9000) + "/");
        // Signed query parameters present (GET-only, expiring signature).
        assertThat(url).contains("X-Amz-Signature=");
        assertThat(url).contains("X-Amz-Expires=300");

        // The presigned URL serves the bytes without any credentials.
        HttpResponse<byte[]> response = HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(URI.create(url)).GET().build(),
                HttpResponse.BodyHandlers.ofByteArray());
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.body()).isEqualTo(PNG);

        storage.delete(objectKey);
    }

    /**
     * Stored objects carry a cache header bounded by the link lifetime, and a URL depends only on its key, signing time and
     * lifetime, so requests within one signing window get the same URL and a browser cache can hit.
     * URLs are compared without printing them.
     */
    @Test
    void storedObjectsMayBeCachedAndAUrlIsTheSameForTheSameSigningTime() throws Exception {
        String objectKey = "integration/" + UUID.randomUUID() + ".png";
        storage.store(objectKey, PNG, "image/png");
        Instant signedAt = Instant.now().minusSeconds(120).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        Duration ttl = Duration.ofMinutes(5);

        String url = storage.generatePresignedGetUrl(objectKey, signedAt, ttl);

        assertThat(url.equals(storage.generatePresignedGetUrl(objectKey, signedAt, ttl))).as("same URL").isTrue();
        assertThat(url.equals(storage.generatePresignedGetUrl(objectKey, signedAt.plusSeconds(60), ttl)))
                .as("another signing time, another URL").isFalse();
        HttpResponse<byte[]> response = get(url);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.body()).isEqualTo(PNG);
        // Kept no longer than a link lives (the default 5 min), so a deleted photo leaves browser caches.
        assertThat(response.headers().firstValue("Cache-Control")).contains("private, max-age=300");
        // Signed so long ago that its lifetime has passed: the store refuses it.
        assertThat(get(storage.generatePresignedGetUrl(objectKey, Instant.now().minusSeconds(600), ttl)).statusCode())
                .isEqualTo(403);

        storage.delete(objectKey);
    }

    /**
     * Whoever may see a spot gets its photo's address, so the address must not say whose photo it is.
     * It is checked without being printed.
     */
    @Test
    void theAddressOfAnUploadedPhotoDoesNotNameItsOwner() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID mediaId = media.upload(new UploadMediaCommand(owner, "image/jpeg", TestImages.photoJpeg(900, 600)))
                .mediaId();

        for (MediaVariant variant : MediaVariant.values()) {
            MediaAccessUrl address = media.createAccessUrlForInternalCaller(mediaId, variant);

            assertThat(address.variant()).isEqualTo(variant);
            assertThat(get(address.url()).statusCode()).as("answer for the %s photo", variant).isEqualTo(200);
            assertThat(address.url().contains(owner.toString())).as("the %s photo's address names its owner", variant)
                    .isFalse();
        }
    }

    private static HttpResponse<byte[]> get(String url) throws Exception {
        return HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create(url)).GET().build(),
                HttpResponse.BodyHandlers.ofByteArray());
    }

    @Test
    void accountErasureDeletesMinioObjectAndIsIdempotentWhenAlreadyGone() throws Exception {
        UUID owner = UUID.randomUUID();
        String objectKey = "erasure/" + UUID.randomUUID() + ".png";
        storage.store(objectKey, PNG, "image/png");
        Instant now = Instant.parse("2026-08-14T12:00:00Z");
        MediaFile media = MediaFile.create(
                owner, BUCKET, objectKey, "image/png", PNG.length, UUID.randomUUID().toString(), null, null, now);
        media.markReady(now);
        mediaFiles.save(MediaPersistenceMapper.toEntity(media));
        assertThat(listObjectNames()).contains(objectKey);

        UserErasureRequestedEvent event = new UserErasureRequestedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, now);
        erasureHandler.handle(event);
        assertThat(listObjectNames()).doesNotContain(objectKey);
        erasureHandler.handle(event);
        // U05: the ACK is queued in the outbox once the object is confirmed gone; redelivery adds none.
        assertThat(jdbc.queryForObject("""
                SELECT COUNT(*) FROM outbox_events
                WHERE aggregate_type = 'AccountErasure' AND aggregate_id = ?
                """, Long.class, event.erasureRequestId())).isEqualTo(1);
    }

    @Test
    void storageAccountReachesOnlyTheObjectsOfTheMediaBucket() {
        Map<String, String> env = Map.of("ROOT_USER", ACCESS_KEY, "ROOT_PASSWORD", SECRET_KEY, "BUCKET", BUCKET,
                "MEDIA_USER", MediaStorageAccount.ACCESS_KEY, "MEDIA_PASSWORD", MediaStorageAccount.SECRET_KEY);

        String output = MediaStorageAccount.mc(MINIO, env, """
                set -eu
                printf '%s\\n%s\\n' "$ROOT_USER" "$ROOT_PASSWORD" | mc alias set root http://minio:9000
                printf '%s\\n%s\\n' "$MEDIA_USER" "$MEDIA_PASSWORD" | mc alias set media http://minio:9000
                mc mb root/another-bucket
                echo content | mc pipe root/another-bucket/key
                denied() {
                  if out="$(mc "$@" </dev/null 2>&1)"; then echo "ALLOWED: mc $*"; exit 1; fi
                  case "$out" in *"Access Denied"*|*"Insufficient permissions"*) ;; *) echo "mc $*: $out"; exit 1 ;; esac
                }
                denied cat media/another-bucket/key
                denied ls media/another-bucket
                denied pipe media/another-bucket/new
                denied rm media/another-bucket/key
                denied mb media/new-bucket
                denied anonymous set download "media/$BUCKET"
                denied admin info media
                denied admin user list media
                denied admin policy list media
                denied admin config get media api
                # On the account itself MinIO allows these unless a policy denies them.
                denied admin user svcacct add media "$MEDIA_USER"
                denied admin user add media "$MEDIA_USER" another-password
                echo "all denied"
                """);

        assertThat(output).contains("all denied");
    }

    private java.util.List<String> listObjectNames() throws Exception {
        java.util.ArrayList<String> names = new java.util.ArrayList<>();
        for (var result : minio.listObjects(
                ListObjectsArgs.builder().bucket(BUCKET).recursive(true).build())) {
            Item item = result.get();
            names.add(item.objectName());
        }
        return names;
    }
}
