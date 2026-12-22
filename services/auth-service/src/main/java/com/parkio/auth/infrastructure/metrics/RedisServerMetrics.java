package com.parkio.auth.infrastructure.metrics;

import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.Properties;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Memory of the Redis server this service uses, for the alerts RedisMemoryHigh and RedisWritesRefused
 * (docker/prometheus/alerts.yml): {@code parkio_redis_memory_used_bytes}, {@code parkio_redis_memory_max_bytes}
 * (0: no limit) and {@code parkio_redis_oom_errors_total}, the commands the server has refused because its memory
 * was full. The last one is a counter, not a gauge: the exporter drops {@code _total} from a gauge's name.
 *
 * <p>The server is asked at most once per {@link #REFRESH}, a failed attempt included, so a scrape waits for an
 * unreachable Redis once and never fails: the three then report NaN, which fires neither alert.
 */
@Component
public class RedisServerMetrics {

    static final Duration REFRESH = Duration.ofSeconds(15);

    private static final Logger log = LoggerFactory.getLogger(RedisServerMetrics.class);
    private static final Snapshot UNKNOWN = new Snapshot(Double.NaN, Double.NaN, Double.NaN);

    record Snapshot(double usedBytes, double maxBytes, double oomErrors) {
    }

    private final StringRedisTemplate redis;
    private final LongSupplier nanoTime;
    private Snapshot snapshot;
    private long readAt;

    @Autowired
    public RedisServerMetrics(StringRedisTemplate redis, MeterRegistry registry) {
        this(redis, registry, System::nanoTime);
    }

    RedisServerMetrics(StringRedisTemplate redis, MeterRegistry registry, LongSupplier nanoTime) {
        this.redis = redis;
        this.nanoTime = nanoTime;
        Gauge.builder("parkio.redis.memory.used", this, metrics -> metrics.current().usedBytes())
                .baseUnit("bytes")
                .description("Memory used by the Redis server (INFO used_memory)")
                .register(registry);
        Gauge.builder("parkio.redis.memory.max", this, metrics -> metrics.current().maxBytes())
                .baseUnit("bytes")
                .description("Memory limit of the Redis server (INFO maxmemory); 0 when it has none")
                .register(registry);
        FunctionCounter.builder("parkio.redis.oom.errors", this, metrics -> metrics.current().oomErrors())
                .description("Commands the Redis server refused because its memory was full (INFO errorstat_OOM)")
                .register(registry);
    }

    private synchronized Snapshot current() {
        long now = nanoTime.getAsLong();
        if (snapshot == null || now - readAt >= REFRESH.toNanos()) {
            snapshot = read();
            // Counted from the answer, so an attempt that ran into the time-out is not repeated at once.
            readAt = nanoTime.getAsLong();
        }
        return snapshot;
    }

    private Snapshot read() {
        try {
            Properties memory = info("memory");
            return new Snapshot(
                    Double.parseDouble(memory.getProperty("used_memory")),
                    Double.parseDouble(memory.getProperty("maxmemory")),
                    count(info("errorstats").getProperty("errorstat_OOM")));
        } catch (RuntimeException ex) {
            log.debug("Redis memory metrics unavailable; cause={}", ex.getClass().getSimpleName());
            return UNKNOWN;
        }
    }

    private Properties info(String section) {
        Properties answer = redis.execute((RedisCallback<Properties>) connection ->
                connection.serverCommands().info(section));
        return answer == null ? new Properties() : answer;
    }

    /** {@code count=3}; the server leaves the line out until the first refusal. */
    private static double count(String errorStat) {
        return errorStat == null ? 0 : Double.parseDouble(errorStat.substring(errorStat.indexOf('=') + 1).trim());
    }
}
