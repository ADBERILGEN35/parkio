package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.port.DurableErasureRecordStore;
import com.parkio.auth.infrastructure.persistence.ErasureDurableWorkerRepository;
import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

class ErasureDurableRecordingWorkerTest {

    /**
     * With recording on, a request whose record could not be stored is completed only by the worker. Such a
     * configuration used to start, and left that erasure open for good.
     */
    @Test
    void durableRecordingDoesNotStartWithoutItsRetryWorker() {
        assertThatThrownBy(() -> worker(false, true))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("durable-recording-retry-worker-enabled=true");
    }

    @Test
    void everyOtherCombinationStarts() {
        assertThatCode(() -> worker(true, true)).doesNotThrowAnyException();
        assertThatCode(() -> worker(false, false)).as("the default").doesNotThrowAnyException();
        assertThatCode(() -> worker(true, false)).doesNotThrowAnyException();
    }

    private static ErasureDurableRecordingWorker worker(boolean workerEnabled, boolean recordingEnabled) {
        return new ErasureDurableRecordingWorker(
                mock(AccountErasureApplicationService.class),
                mock(ErasureDurableWorkerRepository.class),
                new StaticListableBeanFactory().getBeanProvider(DurableErasureRecordStore.class),
                Clock.systemUTC(), workerEnabled, recordingEnabled, 20, 10, 5000, 900000, 120000);
    }
}
