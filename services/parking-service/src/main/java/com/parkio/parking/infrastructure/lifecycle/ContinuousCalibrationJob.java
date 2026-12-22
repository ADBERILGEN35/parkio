package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.ContinuousCalibrationRowProcessor;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.calibration.CalibrationEngineType;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** No transaction here: the processor opens one per row, and an outer one would hold a second connection. */
@Component
@ConditionalOnProperty(
        name = "parkio.lifecycle.calibration.enabled",
        havingValue = "true",
        matchIfMissing = false)
public class ContinuousCalibrationJob {

    private static final Logger log = LoggerFactory.getLogger(ContinuousCalibrationJob.class);

    private static final List<CalibrationEngineType> ENGINES =
            List.of(CalibrationEngineType.TRUST, CalibrationEngineType.FRAUD);

    private final ContinuousCalibrationRowProcessor processor;
    private final ContinuousCalibrationObserverPort observer;
    private final int batchSize;

    public ContinuousCalibrationJob(
            ContinuousCalibrationRowProcessor processor,
            ContinuousCalibrationObserverPort observer,
            @Value("${parkio.lifecycle.calibration.batch-size:50}") int batchSize) {
        this.processor = processor;
        this.observer = observer;
        this.batchSize = batchSize;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.calibration.fixed-delay-ms:300000}")
    public void processPendingCalibration() {
        for (CalibrationEngineType engineType : ENGINES) {
            try {
                processor.processBatch(engineType, batchSize);
            } catch (RuntimeException ex) {
                observer.recordSchedulerFailed();
                log.error("Continuous calibration run failed engine={}", engineType, ex);
            }
        }
    }
}
