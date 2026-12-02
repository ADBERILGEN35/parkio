package com.parkio.aivalidation.infrastructure.lifecycle;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.parkio.aivalidation.application.AiValidationApplicationService;
import com.parkio.aivalidation.application.port.AiValidationResultRepository;
import com.parkio.aivalidation.domain.AiValidationFinding;
import com.parkio.aivalidation.domain.AiValidationResult;
import com.parkio.aivalidation.domain.AiValidationStatus;
import com.parkio.aivalidation.domain.AiValidationType;
import com.parkio.aivalidation.domain.DecisionSource;
import com.parkio.aivalidation.domain.DeterministicAiValidator;
import com.parkio.aivalidation.domain.ModerationProvenance;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * {@link VisionRevalidationJob} against the real result repository (H2 in PostgreSQL mode)
 * with the application service mocked. A media is re-checked only while its latest result
 * is an infrastructure fail-closed WARNING: once a newer result exists it drops out, and
 * superseded or non-infrastructure WARNINGs never use up the batch. The sweep is
 * provider-neutral, so gemini and claude failures are handled alike.
 */
@SpringBootTest
class VisionRevalidationJobTest {

    /** Each test gets its own month, well away from other tests' rows in the shared H2 database. */
    private static final AtomicInteger MONTH = new AtomicInteger();

    @Autowired
    private AiValidationResultRepository results;

    private final AiValidationApplicationService applicationService = mock(AiValidationApplicationService.class);
    private final MutableClock clock = new MutableClock();
    private final VisionProperties properties = new VisionProperties();
    private Instant base;

    @BeforeEach
    void setUp() {
        base = Instant.parse("2031-01-01T00:00:00Z").plus(Duration.ofDays(31L * MONTH.getAndIncrement()));
        clock.set(base);
        properties.getRevalidation().setMinAge(Duration.ofMinutes(5));
        properties.getRevalidation().setMaxAge(Duration.ofDays(7));
        properties.getRevalidation().setBatchSize(20);
    }

    /** Regression: the superseded failure stayed in the window and was re-checked on every sweep for 7 days. */
    @Test
    void recoveredMediaIsRecheckedOnceNotOnEverySweep() {
        UUID media = UUID.randomUUID();
        infrastructureFailure(media, base.minus(Duration.ofHours(1)), "claude");
        recheckRecovers(media);

        job().sweep();
        clock.set(base.plus(Duration.ofMinutes(10)));
        job().sweep();
        clock.set(base.plus(Duration.ofDays(1)));
        job().sweep();

        verify(applicationService, times(1)).revalidateInfrastructureFailure(media);
    }

    @Test
    void alreadySupersededFailureIsNotRechecked() {
        UUID passedLater = UUID.randomUUID();
        infrastructureFailure(passedLater, base.minus(Duration.ofHours(3)), "gemini");
        passed(passedLater, base.minus(Duration.ofHours(2)));
        UUID uncertainLater = UUID.randomUUID();
        infrastructureFailure(uncertainLater, base.minus(Duration.ofHours(3)), "claude");
        semanticUncertain(uncertainLater, base.minus(Duration.ofHours(2)));
        UUID failedAgainJustNow = UUID.randomUUID();
        infrastructureFailure(failedAgainJustNow, base.minus(Duration.ofHours(3)), "claude");
        infrastructureFailure(failedAgainJustNow, base.minus(Duration.ofMinutes(1)), "claude");

        job().sweep();

        verify(applicationService, never()).revalidateInfrastructureFailure(any());

        // The newer failure becomes due once it is older than min-age; the others never do.
        clock.set(base.plus(Duration.ofMinutes(5)));
        job().sweep();

        verify(applicationService).revalidateInfrastructureFailure(failedAgainJustNow);
        verifyNoMoreInteractions(applicationService);
    }

    @Test
    void stillFailingMediaIsRecheckedOnEachSweepAfterMinAge() {
        UUID media = UUID.randomUUID();
        infrastructureFailure(media, base.minus(Duration.ofHours(1)), "gemini");
        recheckFailsAgain(media);

        job().sweep();
        clock.set(base.plus(Duration.ofMinutes(3)));
        job().sweep();

        verify(applicationService, times(1)).revalidateInfrastructureFailure(media);

        clock.set(base.plus(Duration.ofMinutes(6)));
        job().sweep();

        verify(applicationService, times(2)).revalidateInfrastructureFailure(media);
    }

    @Test
    void olderSupersededAndNonInfrastructureWarningsDoNotStarveALaterFailure() {
        // The old sweep read only the oldest max(batch * 5, batch) = 10 WARNING rows of the window.
        properties.getRevalidation().setBatchSize(2);
        for (int i = 0; i < 6; i++) {
            UUID recovered = UUID.randomUUID();
            infrastructureFailure(recovered, base.minus(Duration.ofHours(5)).plusSeconds(i), "gemini");
            passed(recovered, base.minus(Duration.ofHours(4)));
            semanticUncertain(UUID.randomUUID(), base.minus(Duration.ofHours(5)).plusSeconds(10 + i));
        }
        UUID stillFailing = UUID.randomUUID();
        infrastructureFailure(stillFailing, base.minus(Duration.ofHours(1)), "claude");

        job().sweep();

        verify(applicationService).revalidateInfrastructureFailure(stillFailing);
        verifyNoMoreInteractions(applicationService);
    }

    @Test
    void batchLimitTakesOldestFailuresFirstAndRotatesMediaThatFailAgain() {
        properties.getRevalidation().setBatchSize(2);
        UUID oldest = UUID.randomUUID();
        UUID middle = UUID.randomUUID();
        UUID newest = UUID.randomUUID();
        infrastructureFailure(oldest, base.minus(Duration.ofHours(3)), "gemini");
        infrastructureFailure(middle, base.minus(Duration.ofHours(2)), "claude");
        infrastructureFailure(newest, base.minus(Duration.ofHours(1)), "claude");
        recheckFailsAgain(oldest);
        recheckFailsAgain(middle);
        recheckFailsAgain(newest);

        job().sweep();

        InOrder firstSweep = inOrder(applicationService);
        firstSweep.verify(applicationService).revalidateInfrastructureFailure(oldest);
        firstSweep.verify(applicationService).revalidateInfrastructureFailure(middle);
        verify(applicationService, never()).revalidateInfrastructureFailure(newest);

        // oldest and middle now have fresh failures, so newest is first in line.
        clearInvocations(applicationService);
        clock.set(base.plus(Duration.ofMinutes(6)));
        job().sweep();

        verify(applicationService).revalidateInfrastructureFailure(newest);
        verify(applicationService, times(2)).revalidateInfrastructureFailure(any());
    }

    @Test
    void aRecheckThatThrowsDoesNotStopTheSweep() {
        UUID broken = UUID.randomUUID();
        UUID next = UUID.randomUUID();
        infrastructureFailure(broken, base.minus(Duration.ofHours(2)), "claude");
        infrastructureFailure(next, base.minus(Duration.ofHours(1)), "gemini");
        doThrow(new IllegalStateException("test failure"))
                .when(applicationService).revalidateInfrastructureFailure(broken);

        job().sweep();

        verify(applicationService).revalidateInfrastructureFailure(next);
    }

    @Test
    void failuresOutsideTheAgeWindowAreLeftAlone() {
        infrastructureFailure(UUID.randomUUID(), base.minus(Duration.ofDays(8)), "claude");
        infrastructureFailure(UUID.randomUUID(), base.minus(Duration.ofMinutes(4)), "claude");

        job().sweep();

        verify(applicationService, never()).revalidateInfrastructureFailure(any());
    }

    private VisionRevalidationJob job() {
        return new VisionRevalidationJob(results, applicationService, properties, clock);
    }

    private void recheckRecovers(UUID mediaId) {
        doAnswer(invocation -> passed(mediaId, clock.instant()))
                .when(applicationService).revalidateInfrastructureFailure(mediaId);
    }

    private void recheckFailsAgain(UUID mediaId) {
        doAnswer(invocation -> infrastructureFailure(mediaId, clock.instant(), "claude"))
                .when(applicationService).revalidateInfrastructureFailure(mediaId);
    }

    private AiValidationResult infrastructureFailure(UUID mediaId, Instant at, String provider) {
        return save(mediaId, AiValidationStatus.WARNING,
                DeterministicAiValidator.VISION_OUTCOME_INFRA_PREFIX + "unavailable", provider, at);
    }

    private AiValidationResult semanticUncertain(UUID mediaId, Instant at) {
        return save(mediaId, AiValidationStatus.WARNING,
                DeterministicAiValidator.VISION_OUTCOME_SEMANTIC_UNCERTAIN, "claude", at);
    }

    private AiValidationResult passed(UUID mediaId, Instant at) {
        return save(mediaId, AiValidationStatus.PASSED, null, "claude", at);
    }

    private AiValidationResult save(UUID mediaId, AiValidationStatus status, String outcome,
                                    String provider, Instant at) {
        List<AiValidationFinding> findings = outcome == null ? List.of()
                : List.of(AiValidationFinding.of(AiValidationType.IMAGE_QUALITY, null, 40, outcome, at));
        ModerationProvenance provenance = new ModerationProvenance(DecisionSource.AUTOMATED, provider,
                null, null, null, null, null, null, null, null, null);
        return results.save(new AiValidationResult(UUID.randomUUID(), mediaId, UUID.randomUUID(), null,
                status, 50, 0, 50, 40, findings, List.of(), provenance, at, null));
    }

    private static final class MutableClock extends Clock {
        private Instant now = Instant.EPOCH;

        void set(Instant instant) {
            now = instant;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
