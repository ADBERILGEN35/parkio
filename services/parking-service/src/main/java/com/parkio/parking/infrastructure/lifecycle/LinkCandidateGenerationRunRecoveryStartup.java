package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.port.LinkCandidateGenerationRunPort;
import java.time.Clock;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/**
 * Ends link candidate generation runs that a stopped process left RUNNING. One RUNNING run per pair of sources
 * is allowed, so such a run answers every later request for its pair with 409.
 *
 * <p>The service runs as one instance, as for {@link MunicipalSyncStaleRunRecoveryStartup}: nothing is left to
 * finish a run from before this process, whatever its age. Never lazy: the start instant must be taken before a
 * request of this process can start a run of its own. A failure here never stops the service from starting.
 */
@Component
@Lazy(false)
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
public class LinkCandidateGenerationRunRecoveryStartup implements ApplicationRunner {
    static final String FAILURE_CATEGORY = "process_restarted";
    private static final Logger log = LoggerFactory.getLogger(LinkCandidateGenerationRunRecoveryStartup.class);

    private final LinkCandidateGenerationRunPort runs;
    private final Clock clock;
    private final Instant processStartedAt;

    public LinkCandidateGenerationRunRecoveryStartup(LinkCandidateGenerationRunPort runs, Clock clock) {
        this.runs = runs;
        this.clock = clock;
        this.processStartedAt = clock.instant();
    }

    @Override
    public void run(ApplicationArguments args) {
        try {
            int ended = runs.endRunningStartedBefore(processStartedAt, FAILURE_CATEGORY, clock.instant());
            if (ended > 0) {
                log.info("registry_generation_run_recovered runs={} category={}", ended, FAILURE_CATEGORY);
            }
        } catch (RuntimeException ex) {
            log.warn("registry_generation_run_recovery_failed reason={}", ex.getClass().getSimpleName());
        }
    }
}
