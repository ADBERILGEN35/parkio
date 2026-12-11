package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.infrastructure.persistence.FraudShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.TrustShadowAttemptsAdapter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * {@code parkio.parking.fraud.outcome.set_aside.current}: fraud outcomes the fraud shadow job
 * leaves out for a day at a time because their runs keep failing. The counter of set-aside runs
 * says that it happened; this gauge says how many are waiting now, also those set aside before
 * the process started. Read from the database at most once per {@link #CACHE_TTL}, also while the job is
 * off (then it stays at the count it had when it was turned off). Alert ParkioFraudOutcomesSetAside.
 */
@Component
public class FraudShadowSetAsideMetrics {

    static final String GAUGE = "parkio.parking.fraud.outcome.set_aside.current";
    static final Duration CACHE_TTL = Duration.ofSeconds(60);

    private final FraudShadowAttemptsAdapter attempts;
    private final Clock clock;
    private Instant countedAt;
    private long lastCount;

    public FraudShadowSetAsideMetrics(MeterRegistry registry, FraudShadowAttemptsAdapter attempts, Clock clock) {
        this.attempts = attempts;
        this.clock = clock;
        Gauge.builder(GAUGE, this, FraudShadowSetAsideMetrics::setAsideCount)
                .description("Fraud outcomes left out of the fraud shadow job after "
                        + TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE + " or more failed runs in a row")
                .register(registry);
    }

    /** A failed query is not cached: the next scrape asks again. */
    synchronized double setAsideCount() {
        Instant now = clock.instant();
        if (countedAt == null || !now.isBefore(countedAt.plus(CACHE_TTL))) {
            lastCount = attempts.countSetAside();
            countedAt = now;
        }
        return lastCount;
    }
}
