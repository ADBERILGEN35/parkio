package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.infrastructure.persistence.RewardShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.TrustShadowAttemptsAdapter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * {@code parkio.parking.reward.outcome.set_aside.current}: reward outcomes the reward shadow job
 * leaves out for a day at a time because their runs keep failing. The counter of set-aside runs
 * says that it happened; this gauge says how many are waiting now, also those set aside before
 * the process started. Read from the database at most once per {@link #CACHE_TTL}, also while the job is
 * off (then it stays at the count it had when it was turned off). Alert ParkioRewardOutcomesSetAside.
 */
@Component
public class RewardShadowSetAsideMetrics {

    static final String GAUGE = "parkio.parking.reward.outcome.set_aside.current";
    static final Duration CACHE_TTL = Duration.ofSeconds(60);

    private final RewardShadowAttemptsAdapter attempts;
    private final Clock clock;
    private Instant countedAt;
    private long lastCount;

    public RewardShadowSetAsideMetrics(MeterRegistry registry, RewardShadowAttemptsAdapter attempts, Clock clock) {
        this.attempts = attempts;
        this.clock = clock;
        Gauge.builder(GAUGE, this, RewardShadowSetAsideMetrics::setAsideCount)
                .description("Reward outcomes left out of the reward shadow job after "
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
