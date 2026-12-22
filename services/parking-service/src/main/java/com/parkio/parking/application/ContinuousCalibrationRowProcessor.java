package com.parkio.parking.application;

import com.parkio.parking.application.calibration.CalibrationCandidate;
import com.parkio.parking.application.calibration.CalibrationFailureStage;
import com.parkio.parking.application.calibration.CalibrationProcessingResult;
import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.application.port.CalibrationAttemptsPort;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.calibration.CalibrationEngineType;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Runs one engine's calibration batch: each evaluation is copied in a transaction of its own, so a row that
 * fails takes nothing with it, and at most one due report follows in another. A row whose user was erased
 * after the batch was read is not copied (D-C1).
 */
@Component
public class ContinuousCalibrationRowProcessor {

    private static final Logger log = LoggerFactory.getLogger(ContinuousCalibrationRowProcessor.class);

    private enum Row { APPENDED, DUPLICATE, SKIPPED, FAILED }

    private final ContinuousCalibrationApplicationService service;
    private final ParkingOwnerFence ownerFence;
    private final CalibrationAttemptsPort attempts;
    private final ContinuousCalibrationObserverPort observer;
    private final TransactionTemplate transactions;

    public ContinuousCalibrationRowProcessor(
            ContinuousCalibrationApplicationService service,
            ParkingOwnerFence ownerFence,
            CalibrationAttemptsPort attempts,
            ContinuousCalibrationObserverPort observer,
            PlatformTransactionManager transactionManager) {
        this.service = Objects.requireNonNull(service, "service");
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.attempts = Objects.requireNonNull(attempts, "attempts");
        this.observer = Objects.requireNonNull(observer, "observer");
        this.transactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public CalibrationProcessingResult processBatch(CalibrationEngineType engineType, int limit) {
        List<? extends CalibrationCandidate> candidates = service.findCandidates(engineType, limit);
        observer.recordSchedulerCandidates(engineType, candidates.size());
        int appended = 0;
        int duplicate = 0;
        int failed = 0;
        for (CalibrationCandidate candidate : candidates) {
            observer.recordCandidateReceived(engineType);
            switch (process(candidate)) {
                case APPENDED -> {
                    appended++;
                    observer.recordObservationAppended(engineType);
                }
                case DUPLICATE -> {
                    duplicate++;
                    observer.recordObservationDuplicate(engineType);
                }
                case FAILED -> failed++;
                case SKIPPED -> { }
            }
        }
        CalibrationProcessingResult result =
                result(engineType, candidates.size(), appended, duplicate, failed, reportDueWindow(engineType));
        observer.recordProcessingResult(result);
        observer.recordSchedulerCompleted(engineType, candidates.size() - failed);
        return result;
    }

    private Row process(CalibrationCandidate candidate) {
        try {
            return transactions.execute(status -> {
                if (!ownerFence.admitWrite(candidate.subjectId())
                        || !attempts.holdEvaluation(candidate.engineType(), candidate.evaluationId())) {
                    return Row.SKIPPED;
                }
                boolean appended = service.observe(candidate);
                attempts.clear(candidate.engineType(), candidate.evaluationId());
                return appended ? Row.APPENDED : Row.DUPLICATE;
            });
        } catch (RuntimeException ex) {
            CalibrationFailureStage stage = isDatabaseFailure(ex)
                    ? CalibrationFailureStage.OBSERVATION_APPEND
                    : CalibrationFailureStage.OBSERVATION_BUILD;
            observer.recordObservationFailure(candidate.engineType(), stage);
            log.warn("Calibration observation failed engine={} evaluationId={} stage={} cause={}",
                    candidate.engineType(), candidate.evaluationId(), stage, ex.toString());
            attempts.recordFailure(candidate.engineType(), candidate.evaluationId(), stage);
            return Row.FAILED;
        }
    }

    private Optional<UUID> reportDueWindow(CalibrationEngineType engineType) {
        Optional<DueCalibrationWindow> found = service.findDueWindow(engineType);
        if (found.isEmpty()) {
            return Optional.empty();
        }
        DueCalibrationWindow due = found.get();
        try {
            return transactions.execute(status -> service.report(due));
        } catch (RuntimeException ex) {
            observer.recordReportFailure(engineType, CalibrationFailureStage.REPORT_GENERATION);
            log.warn("Calibration report failed cohort={} windowStart={} cause={}",
                    due.cohort().canonicalKey(), due.window().start(), ex.toString());
            if (!isDatabaseFailure(ex)) {
                // The stored observations themselves fail, so the next run would fail too, and every later
                // window would wait behind this one.
                transactions.executeWithoutResult(status -> service.reportFailed(due));
            }
            return Optional.empty();
        }
    }

    private static boolean isDatabaseFailure(RuntimeException ex) {
        return ex instanceof DataAccessException || ex instanceof TransactionException;
    }

    private static CalibrationProcessingResult result(
            CalibrationEngineType engineType, int candidates, int appended, int duplicate, int failed,
            Optional<UUID> reportId) {
        if (reportId.isPresent()) {
            return CalibrationProcessingResult.reportGenerated(
                    engineType, candidates, appended, duplicate, failed, reportId.get());
        }
        if (candidates > 0 && failed == candidates) {
            return CalibrationProcessingResult.failed(
                    engineType, candidates, CalibrationFailureStage.OBSERVATION_APPEND);
        }
        if (candidates > 0 && duplicate == candidates) {
            return CalibrationProcessingResult.duplicate(engineType, candidates, duplicate);
        }
        return CalibrationProcessingResult.appended(engineType, candidates, appended, duplicate, failed);
    }
}
