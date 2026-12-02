package com.parkio.aivalidation.application.port;

import com.parkio.aivalidation.domain.AiValidationResult;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link AiValidationResult} (with its findings and fit estimates). */
public interface AiValidationResultRepository {

    AiValidationResult save(AiValidationResult result);

    Optional<AiValidationResult> findById(UUID id);

    List<AiValidationResult> findByMediaId(UUID mediaId);

    List<AiValidationResult> findByParkingSpotId(UUID parkingSpotId);

    /**
     * Media whose latest result is an infrastructure fail-closed WARNING (a finding message
     * starting with {@code vision_outcome:INFRASTRUCTURE:}) created in [oldestInclusive,
     * newestExclusive). Returns those latest results, oldest first, at most {@code limit}.
     * A media with any newer result, whatever its status or age, is not returned, so
     * superseded failures and other WARNINGs never use up the limit. Used by the
     * infrastructure-failure recovery sweep.
     */
    List<AiValidationResult> findLatestInfrastructureFailures(
            Instant oldestInclusive, Instant newestExclusive, int limit);
}
