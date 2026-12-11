package com.parkio.parking.infrastructure.ispark;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * The adapter's refusal windows are the ones the recording rule holds the critical alerts back in, so a run
 * is never paused outside them and an outage that outlasts one still fails right after it.
 */
class IsparkRefusalWindowTest {

    private static final Path RULES = Path.of("").toAbsolutePath()
            .resolve("../../docker/prometheus/municipal-source-health-recording-rules.yml").normalize();

    /** {@code vector((time() + 32400) % 86400) < 7200}: the window starts 32400 s before midnight and lasts 7200 s. */
    private static final Pattern WINDOW = Pattern.compile("\\(time\\(\\) \\+ (\\d+)\\) % 86400\\) < (\\d+)");

    @Test
    void theWindowsAreTheRecordingRulesMinuteByMinute() throws Exception {
        List<long[]> windows = new ArrayList<>();
        Matcher window = WINDOW.matcher(Files.readString(RULES));
        while (window.find()) {
            windows.add(new long[] {Long.parseLong(window.group(1)), Long.parseLong(window.group(2))});
        }
        assertThat(windows).hasSize(2);

        Instant midnight = Instant.parse("2026-12-11T00:00:00Z");
        for (long minute = 0; minute < 24 * 60; minute++) {
            Instant now = midnight.plus(Duration.ofMinutes(minute));
            long t = now.getEpochSecond();
            boolean inRule = windows.stream().anyMatch(w -> (t + w[0]) % 86400 < w[1]);

            assertThat(IsparkMunicipalParkingAdapter.accessWindowEnd(now).isPresent()).as("%s", now).isEqualTo(inRule);
        }
    }

    @Test
    void eachWindowEndsWhereTheRuleSaysSo() {
        assertThat(IsparkMunicipalParkingAdapter.accessWindowEnd(Instant.parse("2026-12-11T16:59:00Z")))
                .contains(Instant.parse("2026-12-11T17:00:00Z"));
        assertThat(IsparkMunicipalParkingAdapter.accessWindowEnd(Instant.parse("2026-12-11T22:00:00Z")))
                .contains(Instant.parse("2026-12-12T06:00:00Z"));
        assertThat(IsparkMunicipalParkingAdapter.accessWindowEnd(Instant.parse("2026-12-12T05:59:00Z")))
                .contains(Instant.parse("2026-12-12T06:00:00Z"));
        assertThat(IsparkMunicipalParkingAdapter.accessWindowEnd(Instant.parse("2026-12-12T06:00:00Z"))).isEmpty();
    }
}
