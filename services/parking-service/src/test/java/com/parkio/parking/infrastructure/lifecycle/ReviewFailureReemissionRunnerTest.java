package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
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
        UUID third = UUID.randomUUID();
        when(service.reemitBatch(second, 2, false)).thenReturn(new BatchResult(1, 0, 0, 1, 0, third));
        when(service.countReviewFailedSpotsOfErasedOwners()).thenReturn(4L);

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 2, 10, null).reemit();

        assertThat(report.lastSpotId()).isEqualTo(third);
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

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 1, 3, null).reemit();

        verify(service, times(3)).reemitBatch(any(), anyInt(), anyBoolean());
        assertThat(report.batches()).isEqualTo(3);
        assertThat(report.complete()).isFalse();
    }

    @Test
    void stopsAtAFailedBatch() {
        UUID first = UUID.randomUUID();
        when(service.reemitBatch(null, 1, false)).thenReturn(new BatchResult(1, 1, 0, 0, 0, first));
        when(service.reemitBatch(first, 1, false)).thenThrow(new IllegalStateException("synthetic"));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, false, 1, 10, null).reemit();

        assertThat(report.batches()).isEqualTo(1);
        assertThat(report.emitted()).isEqualTo(1);
        assertThat(report.failed()).isTrue();
        assertThat(report.complete()).isFalse();
        // The failed batch rolled back: the next run starts after the last batch that committed.
        assertThat(report.lastSpotId()).isEqualTo(first);
    }

    @Test
    void aDryRunAsksForDryRunBatches() {
        when(service.reemitBatch(isNull(), anyInt(), anyBoolean())).thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        // An empty start-after (the property's default) starts from the first spot.
        new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, true, 200, 50, "").run(mock(ApplicationArguments.class));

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

        Report report = new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, false, 2, 10, null).reemit();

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

        Report report = new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, false, 1, 3, null).reemit();

        verify(service, times(3)).reemitErasedOwnerBatch(any(), anyInt(), anyBoolean());
        assertThat(report.complete()).isFalse();
    }

    @Test
    void anErasedOwnerSpotsDryRunAsksForDryRunBatches() {
        when(service.reemitErasedOwnerBatch(isNull(), anyInt(), anyBoolean()))
                .thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, true, 200, 50, null)
                .run(mock(ApplicationArguments.class));

        verify(service).reemitErasedOwnerBatch(null, 200, true);
        verify(service, never()).reemitErasedOwnerBatch(any(), anyInt(), eq(false));
        verify(service, never()).reemitBatch(any(), anyInt(), anyBoolean());
    }

    @Test
    void theReviewFailedModeLeavesTheSentinelsSpotsToTheirOwnMode() {
        when(service.reemitBatch(isNull(), anyInt(), anyBoolean())).thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, true, 200, 50, null).reemit();

        assertThat(report.mode()).isEqualTo(Mode.REVIEW_FAILED);
        verify(service, never()).reemitErasedOwnerBatch(any(), anyInt(), anyBoolean());
    }

    // --- start-after: past BATCH_SIZE x MAX_BATCHES spots, the next run goes on where the last stopped ---

    /**
     * A run capped by max-batches reports the last spot it reached; started after that spot, the
     * next run goes on from there instead of walking the spots already sent from the first id again.
     */
    @Test
    void aRunStartsAfterTheGivenSpotAndReportsTheLastSpotItReached() {
        UUID resumeAfter = UUID.randomUUID();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        when(service.reemitErasedOwnerBatch(resumeAfter, 2, false)).thenReturn(new BatchResult(2, 2, 0, 0, 0, first));
        when(service.reemitErasedOwnerBatch(first, 2, false)).thenReturn(new BatchResult(2, 2, 0, 0, 0, second));

        Report report = new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, false, 2, 2,
                resumeAfter.toString()).reemit();

        verify(service, never()).reemitErasedOwnerBatch(isNull(), anyInt(), anyBoolean());
        assertThat(report.startAfter()).isEqualTo(resumeAfter);
        assertThat(report.batches()).isEqualTo(2);
        assertThat(report.emitted()).isEqualTo(4);
        assertThat(report.lastSpotId()).isEqualTo(second);
        assertThat(report.complete()).isFalse();
    }

    /** The #814 mode takes the same start-after; with nothing after it, the run is complete there. */
    @Test
    void theReviewFailedModeStartsAfterTheGivenSpotToo() {
        UUID resumeAfter = UUID.randomUUID();
        when(service.reemitBatch(resumeAfter, 200, true)).thenReturn(new BatchResult(0, 0, 0, 0, 0, null));

        Report report = new ReviewFailureReemissionRunner(service, Mode.REVIEW_FAILED, true, 200, 50,
                " " + resumeAfter + " ").reemit();

        verify(service).reemitBatch(resumeAfter, 200, true);
        assertThat(report.complete()).isTrue();
        assertThat(report.lastSpotId()).isEqualTo(resumeAfter);
    }

    /** A start-after that is not a spot id stops the runner before it reads or writes anything. */
    @Test
    void aStartAfterThatIsNotASpotIdIsRefused() {
        assertThatThrownBy(() -> new ReviewFailureReemissionRunner(service, Mode.ERASED_OWNER_SPOTS, true, 200, 50,
                "not-a-spot-id"))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(service);
    }
}
