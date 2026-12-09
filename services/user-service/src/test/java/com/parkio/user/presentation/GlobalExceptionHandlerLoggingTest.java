package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;

/** A constraint conflict is logged by constraint name; the row values (saved coordinates) stay out of the log. */
class GlobalExceptionHandlerLoggingTest {

    private final GlobalExceptionHandler handler =
            new GlobalExceptionHandler(Clock.fixed(Instant.parse("2026-12-09T10:00:00Z"), ZoneOffset.UTC));
    private final Logger logger = (Logger) LoggerFactory.getLogger(GlobalExceptionHandler.class);
    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();

    @BeforeEach
    void capture() {
        appender.start();
        logger.addAppender(appender);
    }

    @AfterEach
    void release() {
        logger.detachAppender(appender);
    }

    @Test
    void logsTheConstraintNameButNotTheConflictingValues() {
        String detail = "ERROR: duplicate key value violates unique constraint \"uq_recent_destinations_dedupe\" "
                + "Detail: Key (user_profile_id, duplicate_key)=(00000000-0000-4000-8000-000000000001, "
                + "coord:38.42370:27.14280) already exists.";
        DataIntegrityViolationException ex = new DataIntegrityViolationException("could not execute statement",
                new ConstraintViolationException("could not execute statement", new SQLException(detail),
                        "uq_recent_destinations_dedupe"));

        var response = handler.handleDataIntegrity(ex);

        assertThat(response.getStatusCode().value()).isEqualTo(409);
        assertThat(appender.list).isNotEmpty();
        assertThat(appender.list).allSatisfy(event -> {
            assertThat(event.getFormattedMessage()).doesNotContain("38.42370").doesNotContain("coord:");
        });
        assertThat(appender.list).anySatisfy(event ->
                assertThat(event.getFormattedMessage()).contains("uq_recent_destinations_dedupe"));
    }
}
