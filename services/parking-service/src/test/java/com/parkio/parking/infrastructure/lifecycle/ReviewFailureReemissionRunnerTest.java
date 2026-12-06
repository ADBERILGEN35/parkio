package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.ReviewFailureReemissionApplicationService;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService.BatchResult;
import com.parkio.parking.infrastructure.lifecycle.ReviewFailureReemissionRunner.Mode;
import com.parkio.parking.infrastructure.lifecycle.ReviewFailureReemissionRunner.Report;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.boot.ApplicationArguments;

/**
 * Batching of the opt-in re-emission runner: spots already REVIEW_FAILED (#814), and, in its own
 * explicit mode, the spots the erasure sentinel owns (#841).
 */
class ReviewFailureReemissionRunnerTest {

    private final ReviewFailureReemissionApplicationService service =
            mock(ReviewFailureReemissionApplicationService.class);

    @Test
    void walksFullBatchesUntilAShortOne() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        when(service.reemitBatch(null, 2, false)).thenReturn(new BatchResult(2, 2, 0, 0, 0, first));
        when(service.reemitBatch(first, 2, false)).thenReturn(new BatchResult(2, 1, 1, 0, 0, second));
        when(service.reemitBatch(second, 2, false)).thenReturn(new BatchResult(1, 0, 0, 1, 0, UUID.randomUUID()));
        when(service.countReviewFailedSpotsOfErasedOwners()).thenReturn(4L);

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 2, 10).reemit();

        assertThat(report.batches()).isEqualTo(3);
        assertThat(report.scanned()).isEqualTo(5);
        assertThat(report.emitted()).isEqualTo(3);
        assertThat(report.alreadyInOutbox()).isEqualTo(1);
        assertThat(report.withoutHistory()).isEqualTo(1);
        assertThat(report.erasedOwnerSpots()).isEqualTo(4);
        assertThat(report.complete()).isTrue();
        assertThat(report.failed()).isFalse();
    }

    @Test
    void stopsAtMaxBatchesAndSaysItIsNotComplete() {
        when(service.reemitBatch(any(), anyInt(), anyBoolean()))
                .thenAnswer(call -> new BatchResult(1, 1, 0, 0, 0, UUID.randomUUID()));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 1, 3).reemit();

        verify(service, times(3)).reemitBatch(any(), anyInt(), anyBoolean());
        assertThat(report.batches()).isEqualTo(3);
        assertThat(report.complete()).isFalse();
    }

    @Test
    void stopsAtAFailedBatch() {
        UUID first = UUID.randomUUID();
        when(service.reemitBatch(null, 1, false)).thenReturn(new BatchResult(1, 1, 0, 0, 0, first));
        when(service.reemitBatch(first, 1, false)).thenThrow(new IllegalStateException("synthetic"));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 1, 10).reemit();

        assertThat(report.batches()).isEqualTo(1);
        assertThat(report.emitted()).isEqualTo(1);
        assertThat(report.failed()).isTrue();
        assertThat(report.complete()).isFalse();
    }

    @Test
    void aDryRunAsksForDryRunBatches() {
        when(service.reemitBatch(isNull(), anyInt(), anyBoolean())).thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, true, 200, 50).run(mock(ApplicationArguments.class));

        verify(service).reemitBatch(null, 200, true);
        verify(service, never()).reemitBatch(any(), anyInt(), eq(false));
    }

    // --- ERASED_OWNER_SPOTS (#841) ---

    /**
     * The erased owners' spots are walked only in their own mode, in the same bounded batches, and
     * the #814 re-emission is not run alongside it.
     */
    @Test
    void theErasedOwnerSpotsModeWalksOnlyTheSentinelsSpotsInBoundedBatches() {
        UUID first = UUID.randomUUID();
        when(service.reemitErasedOwnerBatch(null, 2, false)).thenReturn(new BatchResult(2, 1, 1, 0, 0, first));
        when(service.reemitErasedOwnerBatch(first, 2, false)).thenReturn(new BatchResult(1, 0, 0, 1, 0, first));

        Report report = new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, false, 2, 10).reemit();

        assertThat(report.mode()).isEqualTo(Mode.ERASED_OWNER_SPOTS);
        assertThat(report.batches()).isEqualTo(2);
        assertThat(report.scanned()).isEqualTo(3);
        assertThat(report.emitted()).isEqualTo(1);
        assertThat(report.alreadyInOutbox()).isEqualTo(1);
        assertThat(report.withoutHistory()).isEqualTo(1);
        assertThat(report.complete()).isTrue();
        verify(service, never()).reemitBatch(any(), anyInt(), anyBoolean());
        verify(service, never()).countReviewFailedSpotsOfErasedOwners();
    }

    @Test
    void theErasedOwnerSpotsModeStopsAtMaxBatches() {
        when(service.reemitErasedOwnerBatch(any(), anyInt(), anyBoolean()))
                .thenAnswer(call -> new BatchResult(1, 1, 0, 0, 0, UUID.randomUUID()));

        Report report = new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, false, 1, 3).reemit();

        verify(service, times(3)).reemitErasedOwnerBatch(any(), anyInt(), anyBoolean());
        assertThat(report.complete()).isFalse();
    }

    @Test
    void anErasedOwnerSpotsDryRunAsksForDryRunBatches() {
        when(service.reemitErasedOwnerBatch(isNull(), anyInt(), anyBoolean()))
                .thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, true, 200, 50)
                .run(mock(ApplicationArguments.class));

        verify(service).reemitErasedOwnerBatch(null, 200, true);
        verify(service, never()).reemitErasedOwnerBatch(any(), anyInt(), eq(false));
        verify(service, never()).reemitBatch(any(), anyInt(), anyBoolean());
    }

    @Test
    void theReviewFailedModeLeavesTheSentinelsSpotsToTheirOwnMode() {
        when(service.reemitBatch(isNull(), anyInt(), anyBoolean())).thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, true, 200, 50).reemit();

        assertThat(report.mode()).isEqualTo(Mode.REVIEW_FAILED);
        verify(service, never()).reemitErasedOwnerBatch(any(), anyInt(), anyBoolean());
    }
}
