package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.ContinuousCalibrationRowProcessor;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.calibration.CalibrationEngineType;
import java.lang.reflect.Method;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.annotation.Transactional;

class ContinuousCalibrationJobTest {

    private final ContinuousCalibrationRowProcessor processor = mock(ContinuousCalibrationRowProcessor.class);
    private final ContinuousCalibrationObserverPort observer = mock(ContinuousCalibrationObserverPort.class);

    @Test
    void oneEngineFailingDoesNotStopTheOther() {
        when(processor.processBatch(CalibrationEngineType.TRUST, 50)).thenThrow(new IllegalStateException("database"));

        new ContinuousCalibrationJob(processor, observer, 50).processPendingCalibration();

        verify(processor).processBatch(CalibrationEngineType.FRAUD, 50);
        verify(observer).recordSchedulerFailed();
    }

    /** An outer transaction would hold a second pooled connection for the whole run. */
    @Test
    void theJobOpensNoTransactionOfItsOwn() throws Exception {
        Method run = ContinuousCalibrationJob.class.getMethod("processPendingCalibration");

        assertThat(run.isAnnotationPresent(Transactional.class)).isFalse();
        assertThat(ContinuousCalibrationJob.class.isAnnotationPresent(Transactional.class)).isFalse();
    }
}
