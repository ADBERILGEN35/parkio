package com.parkio.auth.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.time.Duration;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.RedisServerCommands;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;

/** Read as Prometheus scrapes them: the alert rules in docker/prometheus/alerts.yml use these exact names. */
class RedisServerMetricsTest {

    private final PrometheusMeterRegistry registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final RedisServerCommands server = mock(RedisServerCommands.class);
    private final AtomicInteger asked = new AtomicInteger();
    private final AtomicLong nanos = new AtomicLong();
    private boolean unreachable;
    /** Micrometer holds the source of a gauge weakly, so the test keeps it. */
    private RedisServerMetrics metrics;

    @BeforeEach
    void setUp() {
        RedisConnection connection = mock(RedisConnection.class);
        when(connection.serverCommands()).thenReturn(server);
        when(redis.execute(any(RedisCallback.class))).thenAnswer(call -> {
            asked.incrementAndGet();
            if (unreachable) {
                throw new RedisConnectionFailureException("no route");
            }
            return call.<RedisCallback<?>>getArgument(0).doInRedis(connection);
        });
        memory("1048576", "268435456");
        errors(null);
        metrics = new RedisServerMetrics(redis, registry, nanos::get);
    }

    @Test
    void theAlertsSeriesCarryTheServersNumbers() {
        errors("count=3");

        assertThat(scraped("parkio_redis_memory_used_bytes")).isEqualTo(1_048_576);
        assertThat(scraped("parkio_redis_memory_max_bytes")).isEqualTo(268_435_456);
        assertThat(scraped("parkio_redis_oom_errors_total")).isEqualTo(3);
    }

    /** The server lists an error only after its first occurrence; a counter that appears later hides that one. */
    @Test
    void noRefusalYetIsAZeroAndNotAMissingSeries() {
        assertThat(scraped("parkio_redis_oom_errors_total")).isZero();
    }

    @Test
    void theServerIsAskedOncePerRefreshWhateverTheScrapes() {
        registry.scrape();
        registry.scrape();
        int first = asked.get();
        assertThat(first).as("one snapshot: memory and errorstats").isEqualTo(2);

        memory("2097152", "268435456");
        nanos.addAndGet(RedisServerMetrics.REFRESH.minusNanos(1).toNanos());
        assertThat(scraped("parkio_redis_memory_used_bytes")).isEqualTo(1_048_576);
        nanos.addAndGet(1);
        assertThat(scraped("parkio_redis_memory_used_bytes")).isEqualTo(2_097_152);
        assertThat(asked.get()).isEqualTo(2 * first);
    }

    /** The scrape carries every other metric of the service too, so an unreachable Redis may neither fail nor stall it. */
    @Test
    void anUnreachableServerReportsNaNAndIsNotAskedAgainAtOnce() {
        unreachable = true;

        assertThat(scraped("parkio_redis_memory_used_bytes")).isNaN();
        assertThat(scraped("parkio_redis_memory_max_bytes")).isNaN();
        assertThat(scraped("parkio_redis_oom_errors_total")).isNaN();
        assertThat(asked.get()).isEqualTo(1);

        unreachable = false;
        nanos.addAndGet(Duration.ofSeconds(15).toNanos());
        assertThat(scraped("parkio_redis_memory_used_bytes")).isEqualTo(1_048_576);
    }

    private void memory(String used, String max) {
        Properties answer = new Properties();
        answer.setProperty("used_memory", used);
        answer.setProperty("maxmemory", max);
        when(server.info("memory")).thenReturn(answer);
    }

    private void errors(String oom) {
        Properties answer = new Properties();
        answer.setProperty("errorstat_ERR", "count=12");
        if (oom != null) {
            answer.setProperty("errorstat_OOM", oom);
        }
        when(server.info("errorstats")).thenReturn(answer);
    }

    private double scraped(String series) {
        return registry.scrape().lines()
                .filter(line -> line.startsWith(series + " "))
                .map(line -> Double.parseDouble(line.substring(line.indexOf(' ') + 1)))
                .findFirst().orElseThrow(() -> new AssertionError("no series " + series));
    }
}
