package com.parkio.media.infrastructure.config;

import com.parkio.media.application.MediaAccessUrlPolicy;
import com.parkio.media.application.MediaUploadConstraints;
import com.parkio.media.application.UploadGate;
import com.parkio.media.application.UploadSlots;
import com.parkio.media.application.port.MediaScanner;
import com.parkio.media.infrastructure.image.ImageIoImageNormalizer;
import com.parkio.media.infrastructure.scanner.ClamavMediaScanner;
import com.parkio.media.infrastructure.scanner.NoOpMediaScanner;
import com.parkio.media.infrastructure.storage.SingleTransmissionInterceptor;
import com.parkio.media.infrastructure.storage.VersionListingClient;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.minio.MinioAsyncClient;
import io.minio.MinioClient;
import java.lang.management.ManagementFactory;
import java.net.Proxy;
import java.time.Clock;
import java.time.Duration;
import java.util.OptionalLong;
import java.util.Set;
import okhttp3.OkHttpClient;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.DependsOn;
import org.springframework.context.annotation.Primary;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.util.StringUtils;

/**
 * Infrastructure wiring: a system-UTC {@link Clock}, MinIO clients built from
 * configuration (internal operations vs browser-facing presign host), the
 * application's {@link MediaUploadConstraints} derived from properties (so the
 * application layer stays free of Spring config types), and scheduling for the
 * outbox relay poller.
 */
@Configuration
@EnableConfigurationProperties(MediaProperties.class)
@EnableScheduling
public class MediaInfrastructureConfig {

    private static final Logger log = LoggerFactory.getLogger(MediaInfrastructureConfig.class);

    /**
     * What a running JVM takes outside the heap for itself: class metadata, compiled code, thread
     * stacks, the collector's and the allocator's own data. 241 MiB were measured on an instance
     * that had served uploads, with a 224 MiB heap.
     */
    static final long JVM_OFF_HEAP_BYTES = 256L * 1024 * 1024;

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    /**
     * Internal MinIO client — PUT, stat, DELETE against the container/cluster
     * endpoint (e.g. {@code http://minio:9000} in compose).
     */
    @Bean
    @DependsOn(MediaStorageCredentialsGuard.BEAN_NAME)
    @Primary
    @Qualifier("internalMinioClient")
    public MinioClient internalMinioClient(MediaProperties properties) {
        return buildMinioClient(properties.getStorage().getEndpoint(), properties.getStorage());
    }

    /**
     * Presign MinIO client — generates GET URLs whose {@code Host} matches what
     * the browser will use (e.g. {@code http://localhost:9000}). SigV4 signs that
     * host; it cannot be rewritten after signing.
     */
    @Bean
    @DependsOn(MediaStorageCredentialsGuard.BEAN_NAME)
    @Qualifier("presignMinioClient")
    public MinioClient presignMinioClient(MediaProperties properties) {
        MediaProperties.Storage storage = properties.getStorage();
        String publicEndpoint = StringUtils.hasText(storage.getPublicEndpoint())
                ? storage.getPublicEndpoint()
                : storage.getEndpoint();
        return buildMinioClient(publicEndpoint, storage);
    }

    /**
     * Version listings for account erasure against the internal endpoint, one ListObjectVersions
     * request per call (the SDK's listing iterator would request further pages on its own).
     */
    @Bean
    @DependsOn(MediaStorageCredentialsGuard.BEAN_NAME)
    public VersionListingClient versionListingClient(MediaProperties properties) {
        MediaProperties.Storage storage = properties.getStorage();
        MinioAsyncClient.Builder builder = MinioAsyncClient.builder()
                .endpoint(storage.getEndpoint())
                .credentials(storage.getAccessKey(), storage.getSecretKey())
                .httpClient(minioHttpClient(storage));
        if (StringUtils.hasText(storage.getRegion())) {
            builder.region(storage.getRegion());
        }
        return new VersionListingClient(builder.build());
    }

    private static MinioClient buildMinioClient(String endpoint, MediaProperties.Storage storage) {
        MinioClient.Builder builder = MinioClient.builder()
                .endpoint(endpoint)
                .credentials(storage.getAccessKey(), storage.getSecretKey())
                .httpClient(minioHttpClient(storage));
        if (StringUtils.hasText(storage.getRegion())) {
            builder.region(storage.getRegion());
        }
        return builder.build();
    }

    /**
     * Every timeout must be positive: OkHttp reads 0 as "no timeout".
     *
     * <p>U05 object write ledger: a request body is sent at most once. The
     * {@link SingleTransmissionInterceptor} makes every body one-shot, so OkHttp sends no follow-up
     * (503 with {@code Retry-After: 0}, 307/308, 408, 421, authentication) and no retry once a body
     * went out; redirects are not followed at all (a 301/302/303 would turn the PUT into a GET whose
     * reply says nothing about the PUT), and no proxy is used (an HTTP intermediary may repeat a
     * request). OkHttp's connection recovery stays on otherwise: listings, HEAD and version-specific
     * DELETEs still try a host's other addresses and replace stale pooled connections, and repeating
     * them is harmless. (For the upload PUT the MinIO SDK turns that recovery off per call.)
     */
    static OkHttpClient minioHttpClient(MediaProperties.Storage storage) {
        requirePositive("connect-timeout", storage.getConnectTimeout());
        requirePositive("read-timeout", storage.getReadTimeout());
        requirePositive("write-timeout", storage.getWriteTimeout());
        requirePositive("call-timeout", storage.getCallTimeout());
        return new OkHttpClient.Builder()
                .connectTimeout(storage.getConnectTimeout())
                .readTimeout(storage.getReadTimeout())
                .writeTimeout(storage.getWriteTimeout())
                .callTimeout(storage.getCallTimeout())
                .addInterceptor(new SingleTransmissionInterceptor())
                .followRedirects(false)
                .followSslRedirects(false)
                .proxy(Proxy.NO_PROXY)
                .build();
    }

    private static void requirePositive(String name, Duration value) {
        if (value == null || value.isZero() || value.isNegative()) {
            throw new IllegalStateException("parkio.media.storage." + name + " must be positive (0 means no timeout)");
        }
    }

    @Bean
    public MediaUploadConstraints mediaUploadConstraints(MediaProperties properties) {
        return new MediaUploadConstraints(
                Set.copyOf(properties.getAllowedContentTypes()),
                properties.getMaxFileSize().toBytes(),
                properties.getMaxImageWidth(),
                properties.getMaxImageHeight(),
                properties.getMaxImagePixels(),
                properties.getUpload().getDailyLimit(),
                properties.getMinImageShortEdge());
    }

    /** Upload slots for the memory and the connection pool this instance really runs with. */
    @Bean
    public UploadSlots uploadSlots(MediaProperties properties, MeterRegistry meterRegistry,
            @Value("${spring.datasource.hikari.maximum-pool-size:10}") int connectionPoolSize) {
        MediaProperties.Upload upload = properties.getUpload();
        UploadSlotDecision decision = uploadSlotDecision(upload.getMaxConcurrent(), Runtime.getRuntime().maxMemory(),
                properties.getMaxFileSize().toBytes(), memoryLimit(), connectionPoolSize);
        registerUploadSlotGauges(meterRegistry, decision);
        return new UploadSlots(decision.slots(), upload.getMaxWait());
    }

    /** What stands between the slots and a single account that would take them all. */
    @Bean
    public UploadGate uploadGate(UploadSlots uploadSlots, MediaProperties properties, Clock clock) {
        return new UploadGate(uploadSlots, properties.getUpload().getHourlyAttempts(), clock);
    }

    /**
     * The figures of the startup decision, so that monitoring sees a reduced slot count and a
     * headroom below one upload's worst case, not only the log. The headroom is not registered when
     * the memory limit could not be read: an absent series, not a made-up number.
     */
    static void registerUploadSlotGauges(MeterRegistry registry, UploadSlotDecision decision) {
        Gauge.builder("parkio.media.upload.slots", decision::slots)
                .description("Uploads processed at once, as decided at startup")
                .register(registry);
        Gauge.builder("parkio.media.upload.slots.configured", decision::configured)
                .description("Uploads processed at once as configured (parkio.media.upload.max-concurrent)")
                .register(registry);
        Gauge.builder("parkio.media.upload.offheap.required", decision::offHeapBytesPerUpload)
                .description("Memory outside the heap one upload takes at most")
                .baseUnit("bytes")
                .register(registry);
        decision.offHeapHeadroomBytes().ifPresent(headroom ->
                Gauge.builder("parkio.media.upload.offheap.headroom", () -> headroom)
                        .description("Memory outside the heap left for uploads at startup: the memory limit "
                                + "less the largest heap and the JVM's own share")
                        .baseUnit("bytes")
                        .register(registry));
    }

    /** What the slot count was decided from; the headroom is empty when the memory limit is unknown. */
    record UploadSlotDecision(int slots, int configured, OptionalLong offHeapHeadroomBytes,
            long offHeapBytesPerUpload) {
    }

    /**
     * How many uploads fit at once. On the heap one upload's worst case is the normalizer's plus
     * the uploaded file and one copy of it in transit; outside the heap it is the JPEG decoder's,
     * and what is left there is {@code memoryBytes} less the largest heap and the JVM's own share.
     * A process that goes over its memory limit is killed, so both have to fit. Without a known
     * limit only the heap and the pool are checked.
     */
    static int uploadSlotCount(int configured, long heapBytes, long maxFileBytes, OptionalLong memoryBytes,
            int connectionPoolSize) {
        return uploadSlotDecision(configured, heapBytes, maxFileBytes, memoryBytes, connectionPoolSize).slots();
    }

    static UploadSlotDecision uploadSlotDecision(int configured, long heapBytes, long maxFileBytes,
            OptionalLong memoryBytes, int connectionPoolSize) {
        long heapPerUpload = ImageIoImageNormalizer.WORST_CASE_HEAP_BYTES + 2 * maxFileBytes;
        long offHeapPerUpload = ImageIoImageNormalizer.WORST_CASE_OFF_HEAP_BYTES;
        long offHeapBytes = memoryBytes.isPresent()
                ? Math.max(0, memoryBytes.getAsLong() - heapBytes - JVM_OFF_HEAP_BYTES)
                : Long.MAX_VALUE;
        int slots = UploadSlots.fitting(configured, heapBytes, heapPerUpload, offHeapBytes, offHeapPerUpload,
                connectionPoolSize);
        String outsideHeap = memoryBytes.isPresent()
                ? "%d MiB, %d MiB per upload (%d MiB memory less the heap and %d MiB for the JVM)".formatted(
                        offHeapBytes >> 20, offHeapPerUpload >> 20, memoryBytes.getAsLong() >> 20,
                        JVM_OFF_HEAP_BYTES >> 20)
                : "not checked, the memory limit could not be read";
        log.info("Upload slots: {} (configured {}; heap {} MiB, {} MiB per upload; outside the heap {}; "
                        + "connection pool {})",
                slots, configured, heapBytes >> 20, heapPerUpload >> 20, outsideHeap, connectionPoolSize);
        if (offHeapBytes < offHeapPerUpload) {
            log.warn("The memory outside the heap is below one upload's worst case: a large JPEG stored in several "
                    + "scans can take this instance over its memory limit. Give it more memory or a smaller heap.");
        }
        return new UploadSlotDecision(slots, configured,
                memoryBytes.isPresent() ? OptionalLong.of(offHeapBytes) : OptionalLong.empty(), offHeapPerUpload);
    }

    /** The container's memory limit, or the host's memory without one; empty when the JVM does not tell. */
    private static OptionalLong memoryLimit() {
        if (ManagementFactory.getOperatingSystemMXBean() instanceof com.sun.management.OperatingSystemMXBean system
                && system.getTotalMemorySize() > 0) {
            return OptionalLong.of(system.getTotalMemorySize());
        }
        return OptionalLong.empty();
    }

    @Bean
    public MediaAccessUrlPolicy mediaAccessUrlPolicy(MediaProperties properties) {
        return new MediaAccessUrlPolicy(properties.getAccessUrlTtl());
    }

    /**
     * Real ClamAV scanner when {@code parkio.media.scanner.enabled=true} (default —
     * production / hosted beta), or a pass-through scanner when disabled (local dev
     * without a clamd container, and tests). Disabling is logged loudly by
     * {@link NoOpMediaScanner}.
     */
    @Bean
    public MediaScanner mediaScanner(MediaProperties properties) {
        MediaProperties.Scanner scanner = properties.getScanner();
        if (!scanner.isEnabled()) {
            return new NoOpMediaScanner();
        }
        return new ClamavMediaScanner(scanner.getHost(), scanner.getPort(),
                scanner.getConnectTimeout(), scanner.getReadTimeout());
    }
}
