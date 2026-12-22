package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.KnownFeedAbsences;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** The list of known İZUM absences reaches the service from one environment variable, and what we ship is readable. */
@ExtendWith(OutputCaptureExtension.class)
class IzumKnownAbsencesConfigTest {
    private static final String VARIABLE = "PARKIO_MUNICIPAL_IZUM_KNOWN_ABSENCES";

    @Test
    void theVariableReplacesTheWholeList() {
        // Compose turns an empty value into the default, so "none" is how an operator clears the list.
        assertThat(IzumReadTimeoutConfigTest.bindIzum(Map.of(VARIABLE, "none")).getKnownAbsences())
                .containsExactly("none");
        assertThat(IzumReadTimeoutConfigTest.bindIzum(
                        Map.of(VARIABLE, "A:2026-11-10:2026-12-22,B:2026-12-01:2026-12-22")).getKnownAbsences())
                .containsExactly("A:2026-11-10:2026-12-22", "B:2026-12-01:2026-12-22");
    }

    @Test
    void everyEntryOfTheProductionComposeOverlayIsReadable(CapturedOutput output) throws Exception {
        String prefix = VARIABLE + ": ${" + VARIABLE + ":-";
        String line = Files.readAllLines(IzumReadTimeoutConfigTest.AZURE_COMPOSE).stream()
                .map(String::strip).filter(text -> text.startsWith(VARIABLE + ":")).findFirst().orElseThrow();
        assertThat(line).startsWith(prefix).endsWith("}");

        List<String> entries = List.of(line.substring(prefix.length(), line.length() - 1).split(","));
        KnownFeedAbsences.parse(entries);

        assertThat(entries).isNotEmpty();
        assertThat(output).doesNotContain("municipal_known_absence_ignored");
    }
}
