package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.moderation.application.ModerationApplicationService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** A spot the expiry pass cannot close is counted and does not hold back the others (#814). */
class SpotReviewFailureExpiryJobTest {

    @Test
    void aSpotThatFailsToCloseIsCountedAndTheRestStillClose() {
        ModerationApplicationService moderation = mock(ModerationApplicationService.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        UUID failing = UUID.randomUUID();
        UUID closing = UUID.randomUUID();
        when(moderation.findFailedSpotsWithAnOpenCase(200)).thenReturn(List.of(failing, closing));
        when(moderation.expireOpenCaseOfFailedSpot(failing)).thenThrow(new IllegalStateException("synthetic"));
        when(moderation.expireOpenCaseOfFailedSpot(closing)).thenReturn(true);

        int closed = new SpotReviewFailureExpiryJob(moderation, registry, 200).expireOpenCases();

        assertThat(closed).isEqualTo(1);
        verify(moderation).expireOpenCaseOfFailedSpot(closing);
        assertThat(registry.get("parkio.moderation.review.failure.expiry.failed").counter().count()).isEqualTo(1.0);
        assertThat(registry.get("parkio.moderation.review.failure.expiry.closed").counter().count()).isEqualTo(1.0);
    }
}
