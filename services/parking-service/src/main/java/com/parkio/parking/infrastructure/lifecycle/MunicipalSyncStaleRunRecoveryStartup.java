package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.MunicipalSyncRunRecoveryService;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.time.Clock;
import java.time.Instant;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/**
 * Clears orphan RUNNING sync locks before scheduled municipal jobs can wedge on
 * {@code concurrent_run}. Runs early; never fails startup when zero rows match.
 *
 * <p>The service runs as one instance, so a run that was RUNNING before this process started has
 * nothing left to finish it: it is recovered whatever its age. Waiting for the stale threshold would
 * keep its source locked for longer than its readings stay fresh. Never lazy: the start instant must
 * be taken before a job or request of this process can start a run of its own.
 */
@Component
@Lazy(false)
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
@ConditionalOnProperty(prefix = "parkio.municipal.sync", name = "stale-run-recovery-enabled", havingValue = "true",
        matchIfMissing = true)
public class MunicipalSyncStaleRunRecoveryStartup implements ApplicationRunner {
    private final MunicipalSyncRunRecoveryService recovery;
    private final MunicipalSourceProperties properties;
    private final Instant processStartedAt;

    public MunicipalSyncStaleRunRecoveryStartup(
            MunicipalSyncRunRecoveryService recovery, MunicipalSourceProperties properties, Clock clock) {
        this.recovery = recovery;
        this.properties = properties;
        this.processStartedAt = clock.instant();
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!properties.getSync().isStaleRunRecoveryEnabled()) {
            return;
        }
        recovery.recoverRunningStartedBefore(processStartedAt);
    }
}
