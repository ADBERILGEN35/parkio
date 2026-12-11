package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.infrastructure.lifecycle.ParkingRecordRetentionJob.Settings;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.JdbcTemplate;

class ParkingRecordRetentionJobTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-11T00:00:00Z"), ZoneOffset.UTC);

    @Test
    void aSyncRunRetentionShorterThanADayIsRefused() {
        Settings halfADay = new Settings(true, false, Duration.ofHours(12), 100);

        assertThatThrownBy(() -> new ParkingRecordRetentionJob(new JdbcTemplate(), CLOCK, new SimpleMeterRegistry(),
                real(), halfADay, real(), real(), real()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("municipal-sync-run-retention");
    }

    @Test
    void aZeroPeriodOrBatchIsRefused() {
        assertThatThrownBy(() -> new Settings(true, true, Duration.ZERO, 100))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new Settings(true, true, Duration.ofDays(1), 0))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void oneFailingJobDoesNotStopTheOthers() {
        FailingOnTriggers jdbc = new FailingOnTriggers();
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, CLOCK, new SimpleMeterRegistry(),
                real(), real(), real(), real(), real());

        job.cleanup();

        assertThat(jdbc.statements).hasSize(7);
        assertThat(jdbc.statements.get(0)).contains("outcome_evaluation_triggers");
        assertThat(jdbc.statements.subList(1, 7)).allMatch(sql -> sql.startsWith("DELETE FROM "));
        assertThat(jdbc.statements.get(6)).contains("calibration_observation");
    }

    private static Settings real() {
        return new Settings(true, false, Duration.ofDays(30), 100);
    }

    /** Records each delete; the trigger table's delete fails as a timed-out statement would. */
    private static final class FailingOnTriggers extends JdbcTemplate {
        private final List<String> statements = new ArrayList<>();

        @Override
        public int update(String sql, Object... args) {
            statements.add(sql);
            if (sql.contains("outcome_evaluation_triggers")) {
                throw new QueryTimeoutException("canceling statement due to lock timeout");
            }
            return 0;
        }
    }
}
