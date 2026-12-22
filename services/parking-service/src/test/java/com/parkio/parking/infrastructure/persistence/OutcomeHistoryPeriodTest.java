package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class OutcomeHistoryPeriodTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-22T00:00:00Z"), ZoneOffset.UTC);

    @Test
    void startsOnePeriodBeforeNow() {
        assertThat(new OutcomeHistoryPeriod(Duration.ofDays(365), CLOCK).start())
                .isEqualTo(Instant.parse("2025-12-22T00:00:00Z"));
    }

    /** A fraud evaluation counts the reporter's outcomes of the last seven days. */
    @Test
    void aPeriodShorterThanTheFraudWindowStopsTheStart() {
        assertThat(new OutcomeHistoryPeriod(Duration.ofDays(7), CLOCK).retention()).isEqualTo(Duration.ofDays(7));
        assertThatThrownBy(() -> new OutcomeHistoryPeriod(Duration.ofDays(6), CLOCK))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("outcome-history-retention");
    }
}
