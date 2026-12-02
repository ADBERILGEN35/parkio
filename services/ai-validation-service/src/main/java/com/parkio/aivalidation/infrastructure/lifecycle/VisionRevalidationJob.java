package com.parkio.aivalidation.infrastructure.lifecycle;

import com.parkio.aivalidation.application.AiValidationApplicationService;
import com.parkio.aivalidation.application.port.AiValidationResultRepository;
import com.parkio.aivalidation.domain.AiValidationResult;
import com.parkio.aivalidation.domain.AiValidationStatus;
import com.parkio.aivalidation.domain.DeterministicAiValidator;
import com.parkio.aivalidation.infrastructure.config.RealVisionProviderCondition;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import java.time.Clock;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Conditional;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Bounded recovery sweep: re-checks media whose latest result is a WARNING tagged as
 * infrastructure fail-closed, created between {@code max-age} and {@code min-age} ago.
 * Does not retry genuine SEMANTIC_UNCERTAIN forever.
 *
 * <p>Only a media's latest result counts. Once a re-check (or any later validation)
 * stores a newer result, the old failure is superseded and the media drops out, so a
 * recovered photo is re-checked once. A re-check that fails again stores a fresh failure,
 * which becomes due after {@code min-age} and queues behind older failures. The query
 * filters superseded and non-infrastructure rows in the database, so they never use up
 * the batch and cannot starve later failures.
 *
 * <p>Quota-aware: batch size and fixed delay are configurable; concurrency remains 1
 * via the application service / classifier single-flight. Provider-neutral (gemini and
 * claude).
 *
 * <p>Off unless {@code parkio.ai.vision.revalidation.enabled=true}
 * ({@code PARKIO_AI_VISION_REVALIDATION_ENABLED}). Known gaps keep it off until #815 is fixed:
 * a re-check result has no parking spot id, so parking-service ignores it, and a photo
 * that keeps failing is re-checked on every sweep.
 */
@Component
@Conditional(RealVisionProviderCondition.class)
@ConditionalOnProperty(name = "parkio.ai.vision.revalidation.enabled", havingValue = "true")
public class VisionRevalidationJob {

    private static final Logger log = LoggerFactory.getLogger(VisionRevalidationJob.class);

    private final AiValidationResultRepository results;
    private final AiValidationApplicationService applicationService;
    private final VisionProperties properties;
    private final Clock clock;

    public VisionRevalidationJob(AiValidationResultRepository results,
                                 AiValidationApplicationService applicationService,
                                 VisionProperties properties,
                                 Clock clock) {
        this.results = results;
        this.applicationService = applicationService;
        this.properties = properties;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${parkio.ai.vision.revalidation.fixed-delay-ms:300000}")
    public void sweep() {
        Instant now = clock.instant();
        Instant newest = now.minus(properties.getRevalidation().getMinAge());
        Instant oldest = now.minus(properties.getRevalidation().getMaxAge());
        int limit = properties.getRevalidation().getBatchSize();

        List<AiValidationResult> due = results.findLatestInfrastructureFailures(oldest, newest, limit);

        Set<UUID> mediaSeen = new HashSet<>();
        int rechecked = 0;
        int failed = 0;
        for (AiValidationResult latest : due) {
            if (rechecked + failed >= limit) {
                break;
            }
            // The query already returns only each media's latest infrastructure failure.
            if (!isInfrastructureFailure(latest) || !mediaSeen.add(latest.mediaId())) {
                continue;
            }
            try {
                applicationService.revalidateInfrastructureFailure(latest.mediaId());
                rechecked++;
            } catch (RuntimeException ex) {
                failed++;
                log.warn("Vision revalidation failed for media {}: {}",
                        latest.mediaId(), ex.getClass().getSimpleName());
            }
        }
        if (rechecked + failed > 0) {
            log.info("Vision revalidation sweep re-checked {} media ({} threw)", rechecked, failed);
        }
    }

    static boolean isInfrastructureFailure(AiValidationResult result) {
        return result.status() == AiValidationStatus.WARNING
                && result.findings().stream().anyMatch(f ->
                f.message() != null
                        && f.message().startsWith(DeterministicAiValidator.VISION_OUTCOME_INFRA_PREFIX));
    }
}
