package com.parkio.user.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import com.parkio.user.application.SavedPlaceApplicationService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.SQLException;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;

class SavedPlacesHomeMigrationRunnerTest {

    @Test
    void aFailedBatchStopsTheRunWithoutFailingTheStartAndIsCounted() {
        SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
        when(savedPlaces.backfillLegacyHomes(10))
                .thenReturn(10)
                .thenThrow(new DataIntegrityViolationException("synthetic batch failure"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SavedPlacesHomeMigrationRunner runner = new SavedPlacesHomeMigrationRunner(savedPlaces, registry, true, 10);

        runner.run(null);

        verify(savedPlaces, times(2)).backfillLegacyHomes(10);
        assertThat(registry.get(SavedPlacesHomeMigrationRunner.FAILED_BATCHES).counter().count()).isEqualTo(1.0);
    }

    @Test
    void aBatchFailingOnACheckConstraintIsLoggedWithTheConstraintAndWithoutTheRow() {
        SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
        SQLException driverError = new CheckViolation(
                "ERROR: new row for relation \"saved_places\" violates check constraint"
                        + " \"chk_saved_places_latitude\"%n  Detail: Failing row contains (41.0123456, 29.0654321, Ev)."
                        .formatted(),
                "chk_saved_places_latitude");
        when(savedPlaces.backfillLegacyHomes(10))
                .thenThrow(new DataIntegrityViolationException("PreparedStatementCallback; " + driverError.getMessage(),
                        driverError));
        Logger logger = (Logger) LoggerFactory.getLogger(SavedPlacesHomeMigrationRunner.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            new SavedPlacesHomeMigrationRunner(savedPlaces, new SimpleMeterRegistry(), true, 10).run(null);
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(appender.list).hasSize(1);
        ILoggingEvent event = appender.list.get(0);
        String logged = event.getFormattedMessage() + System.lineSeparator()
                + ThrowableProxyUtil.asString(event.getThrowableProxy());
        assertThat(logged)
                .contains("chk_saved_places_latitude", "sqlState=23514", "DataIntegrityViolationException")
                .doesNotContain("41.0123456", "29.0654321", "Failing row", "Ev)");
        assertThat(event.getThrowableProxy().getCause()).isNull();
    }

    @Test
    void aCompleteRunCountsNoFailure() {
        SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
        when(savedPlaces.backfillLegacyHomes(10)).thenReturn(3).thenReturn(0);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        new SavedPlacesHomeMigrationRunner(savedPlaces, registry, true, 10).run(null);

        verify(savedPlaces, times(2)).backfillLegacyHomes(10);
        assertThat(registry.get(SavedPlacesHomeMigrationRunner.FAILED_BATCHES).counter().count()).isZero();
    }

    /** Stands in for the driver's exception, which exposes the server message with the constraint name. */
    public static final class CheckViolation extends SQLException {
        private final ServerMessage serverMessage;

        CheckViolation(String message, String constraint) {
            super(message, "23514");
            this.serverMessage = new ServerMessage(constraint);
        }

        public ServerMessage getServerErrorMessage() {
            return serverMessage;
        }
    }

    public record ServerMessage(String getConstraint) {
    }
}
