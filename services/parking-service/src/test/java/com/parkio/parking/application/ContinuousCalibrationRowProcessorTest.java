package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.calibration.CalibrationFailureStage;
import com.parkio.parking.application.calibration.CalibrationProcessingResult;
import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.application.calibration.TrustOutcomeCalibrationPair;
import com.parkio.parking.application.port.CalibrationAttemptsPort;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.calibration.CalibrationWindow;
import com.parkio.parking.infrastructure.metrics.ContinuousCalibrationMetrics;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

class ContinuousCalibrationRowProcessorTest {

    private final ContinuousCalibrationApplicationService service = mock(ContinuousCalibrationApplicationService.class);
    private final ParkingOwnerFence fence = mock(ParkingOwnerFence.class);
    private final CalibrationAttemptsPort attempts = mock(CalibrationAttemptsPort.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final ContinuousCalibrationRowProcessor processor = new ContinuousCalibrationRowProcessor(
            service, fence, attempts, new ContinuousCalibrationMetrics(meters), transactions);

    @BeforeEach
    void admitEveryone() {
        when(fence.admitWrite(any())).thenReturn(true);
        when(attempts.holdEvaluation(any(), any())).thenReturn(true);
        when(transactions.getTransaction(any())).thenAnswer(call -> new SimpleTransactionStatus());
        when(service.findDueWindow(any())).thenReturn(Optional.empty());
    }

    /** One transaction per row: the row that fails is rolled back alone and the ones behind it are stored. */
    @Test
    void aRowThatFailsIsCountedAndTheOthersAreStored() {
        TrustOutcomeCalibrationPair poison = pair();
        TrustOutcomeCalibrationPair valid = pair();
        candidates(poison, valid);
        when(service.observe(poison)).thenThrow(new IllegalArgumentException("unknown enum value"));
        when(service.observe(valid)).thenReturn(true);

        CalibrationProcessingResult result = processor.processBatch(CalibrationEngineType.TRUST, 50);

        assertThat(result.appendedCount()).isEqualTo(1);
        assertThat(result.failedCount()).isEqualTo(1);
        verify(attempts).recordFailure(
                CalibrationEngineType.TRUST, poison.evaluationId(), CalibrationFailureStage.OBSERVATION_BUILD);
        verify(attempts).clear(CalibrationEngineType.TRUST, valid.evaluationId());
        verify(transactions, times(1)).rollback(any());
        verify(transactions, times(1)).commit(any());
    }

    /** D-C1: the user was erased after the batch was read; a copy written now would never be deleted. */
    @Test
    void nothingIsCopiedForAnErasedUser() {
        TrustOutcomeCalibrationPair erased = pair();
        candidates(erased);
        when(fence.admitWrite(erased.subjectId())).thenReturn(false);

        CalibrationProcessingResult result = processor.processBatch(CalibrationEngineType.TRUST, 50);

        assertThat(result.appendedCount()).isZero();
        assertThat(result.failedCount()).isZero();
        verify(service, never()).observe(any());
        verifyNoInteractions(attempts);
    }

    /** Deleted by the retention job, or by the clean-up of an erased user, since the batch was read. */
    @Test
    void nothingIsCopiedFromALedgerRowThatIsGone() {
        TrustOutcomeCalibrationPair gone = pair();
        candidates(gone);
        when(attempts.holdEvaluation(CalibrationEngineType.TRUST, gone.evaluationId())).thenReturn(false);

        CalibrationProcessingResult result = processor.processBatch(CalibrationEngineType.TRUST, 50);

        assertThat(result.appendedCount()).isZero();
        assertThat(result.failedCount()).isZero();
        verify(service, never()).observe(any());
    }

    @Test
    void theResultOfABatchIsCountedOnce() {
        candidates(pair());
        when(service.observe(any())).thenReturn(true);

        processor.processBatch(CalibrationEngineType.TRUST, 50);

        assertThat(meters.get("parkio.parking.calibration.processing.result")
                .tag("engine_type", "TRUST").tag("status", "APPENDED").counter().count()).isEqualTo(1);
    }

    @Test
    void aDueWindowIsReportedWithoutNewObservationsToo() {
        candidates();
        DueCalibrationWindow due = due();
        UUID reportId = UUID.randomUUID();
        when(service.findDueWindow(CalibrationEngineType.TRUST)).thenReturn(Optional.of(due));
        when(service.report(due)).thenReturn(Optional.of(reportId));

        CalibrationProcessingResult result = processor.processBatch(CalibrationEngineType.TRUST, 50);

        assertThat(result.reportId()).contains(reportId);
    }

    /** Otherwise the oldest due window would fail at every run and no later one would be reported. */
    @Test
    void aWindowWhoseObservationsCannotBeReadIsMarkedFailed() {
        candidates();
        DueCalibrationWindow due = due();
        when(service.findDueWindow(CalibrationEngineType.TRUST)).thenReturn(Optional.of(due));
        when(service.report(due)).thenThrow(new IllegalArgumentException("unknown enum value"));

        processor.processBatch(CalibrationEngineType.TRUST, 50);

        verify(service).reportFailed(due);
    }

    @Test
    void aWindowThatMetADatabaseFailureIsTriedAgain() {
        candidates();
        DueCalibrationWindow due = due();
        when(service.findDueWindow(CalibrationEngineType.TRUST)).thenReturn(Optional.of(due));
        when(service.report(due)).thenThrow(new QueryTimeoutException("statement timeout"));

        processor.processBatch(CalibrationEngineType.TRUST, 50);

        verify(service, never()).reportFailed(any());
    }

    private void candidates(TrustOutcomeCalibrationPair... pairs) {
        doReturn(List.of(pairs)).when(service).findCandidates(eq(CalibrationEngineType.TRUST), anyInt());
    }

    private static TrustOutcomeCalibrationPair pair() {
        return ContinuousCalibrationApplicationServiceTest.trustPair("ESTABLISHED", "CONFIRMED_CORRECT");
    }

    private static DueCalibrationWindow due() {
        Instant day = Instant.parse("2026-07-26T00:00:00Z");
        return new DueCalibrationWindow(
                CalibrationCohortKey.parse("TRUST|trust-policy-v1|*|*|MEDIUM_TERM"),
                new CalibrationWindow(day, day.plus(Duration.ofDays(1))));
    }
}
