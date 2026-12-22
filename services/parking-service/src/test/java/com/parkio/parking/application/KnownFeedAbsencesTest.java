package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** An entry covers one absence of one car park and ends by itself; a mistake in it never covers anything. */
@ExtendWith(OutputCaptureExtension.class)
class KnownFeedAbsencesTest {
    private static final KnownFeedAbsences KNOWN = KnownFeedAbsences.parse(List.of("A:2026-11-10:2026-12-22"));
    private static final Instant LAST_SEEN = Instant.parse("2026-11-10T10:41:00Z");
    private static final Instant NOW = Instant.parse("2026-12-23T00:00:00Z");

    @Test
    void coversTheRecordedAbsenceOfThatCarParkOnly() {
        assertThat(KNOWN.covers("A", LAST_SEEN, NOW)).isTrue();
        assertThat(KNOWN.covers("B", LAST_SEEN, NOW)).isFalse();
        assertThat(KNOWN.covers("A", null, NOW)).isFalse();
        assertThat(KnownFeedAbsences.none().covers("A", LAST_SEEN, NOW)).isFalse();
    }

    @Test
    void aSightingAfterTheRecordedDayEndsIt() {
        assertThat(KNOWN.covers("A", Instant.parse("2026-11-10T23:59:59Z"), NOW)).isTrue();
        assertThat(KNOWN.covers("A", Instant.parse("2026-11-11T00:00:00Z"), NOW)).isFalse();
    }

    @Test
    void itHoldsFromTheAcknowledgementForFortyFiveDays() {
        assertThat(KNOWN.covers("A", LAST_SEEN, Instant.parse("2026-12-21T23:59:59Z"))).isFalse();
        assertThat(KNOWN.covers("A", LAST_SEEN, Instant.parse("2026-12-22T00:00:00Z"))).isTrue();
        assertThat(KNOWN.covers("A", LAST_SEEN, Instant.parse("2027-02-04T23:59:59Z"))).isTrue();
        assertThat(KNOWN.covers("A", LAST_SEEN, Instant.parse("2027-02-05T00:00:00Z"))).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "A", "A:2026-11-10", "A:2026-11-10:2026-12-22:x", ":2026-11-10:2026-12-22", "A:10.11.2026:2026-12-22",
        "A:2026-11-10:soon",
        // Acknowledged on the day of the last sighting: a return later that day would go unnoticed.
        "A:2026-11-10:2026-11-10", "A:2026-12-30:2026-12-22"
    })
    void anEntryThatCannotBeUsedCoversNothingAndIsLoggedByPosition(String value, CapturedOutput output) {
        KnownFeedAbsences known = KnownFeedAbsences.parse(List.of("B:2026-11-10:2026-12-22", value));

        assertThat(known.covers("A", LAST_SEEN, NOW)).isFalse();
        assertThat(known.covers("B", LAST_SEEN, NOW)).isTrue();
        assertThat(output).contains("municipal_known_absence_ignored position=2 reason=unreadable");
    }

    @ParameterizedTest
    @ValueSource(strings = {"none", " None "})
    void theWordNoneIsAnEmptyList(String value, CapturedOutput output) {
        assertThat(KnownFeedAbsences.parse(List.of(value)).names(value)).isFalse();
        assertThat(output).doesNotContain("municipal_known_absence_ignored");
    }

    @Test
    void blankEntriesAreNoEntries(CapturedOutput output) {
        KnownFeedAbsences known = KnownFeedAbsences.parse(Arrays.asList("", " ", null, " A : 2026-11-10 : 2026-12-22 "));

        assertThat(known.covers("A", LAST_SEEN, NOW)).isTrue();
        assertThat(output).doesNotContain("municipal_known_absence_ignored");
    }
}
