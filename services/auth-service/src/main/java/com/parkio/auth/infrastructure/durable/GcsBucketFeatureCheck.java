package com.parkio.auth.infrastructure.durable;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;

/**
 * Checks again, while the GCS evidence store is enabled, what startup checks once: that the bucket has
 * Object Retention Lock and Object Versioning (#365 finding 7). With versioning suspended, rewrites of a
 * retained object fail and erasures wait in {@code PENDING_DURABLE}; once its lock has expired, a rewrite
 * would replace the history instead.
 *
 * <p>The gauge {@code parkio.erasure.store.bucket.check.age} is the time since the last check that passed
 * (startup's counts as the first). It grows while a setting is off, while the provider does not answer and
 * while no check runs, so one alert covers all three. The check only reports: it changes neither the
 * bucket nor what the store accepts.
 *
 * <p>Each check runs on a thread of its own, because the provider's client can take up to 50 s to fail and
 * the service's scheduler thread also runs the outbox relay.
 */
class GcsBucketFeatureCheck {

    private static final Logger log = LoggerFactory.getLogger(GcsBucketFeatureCheck.class);

    private final Runnable requireFeatures;
    private final Clock clock;
    private final AtomicBoolean running = new AtomicBoolean();
    private volatile Instant lastPassed;

    GcsBucketFeatureCheck(Runnable requireFeatures, MeterRegistry registry, Clock clock) {
        this.requireFeatures = requireFeatures;
        this.clock = clock;
        this.lastPassed = clock.instant();
        Gauge.builder("parkio.erasure.store.bucket.check.age", this, GcsBucketFeatureCheck::ageSeconds)
                .description("Time since the erasure evidence bucket last passed its retention lock and versioning check")
                .baseUnit("seconds")
                .register(registry);
    }

    @Scheduled(
            initialDelayString = "${parkio.privacy.account-erasure.durable-store.gcs.bucket-check-interval-ms:300000}",
            fixedDelayString = "${parkio.privacy.account-erasure.durable-store.gcs.bucket-check-interval-ms:300000}")
    void schedule() {
        if (running.compareAndSet(false, true)) {
            Thread.ofVirtual().name("durable-store-bucket-check").start(() -> {
                try {
                    check();
                } finally {
                    running.set(false);
                }
            });
        }
    }

    private void check() {
        try {
            requireFeatures.run();
            lastPassed = clock.instant();
        } catch (RuntimeException ex) {
            // The adapter's message names the bucket and the missing feature or the failure's type only.
            log.error("erasure evidence bucket check failed, last passed {}: {}", lastPassed, ex.getMessage());
        }
    }

    private double ageSeconds() {
        return Duration.between(lastPassed, clock.instant()).toSeconds();
    }
}
