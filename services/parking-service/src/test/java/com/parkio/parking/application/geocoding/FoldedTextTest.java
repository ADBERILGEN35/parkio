package com.parkio.parking.application.geocoding;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Locale;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class FoldedTextTest {

    @ParameterizedTest
    @CsvSource({
            "İSKELE, iskele",
            "ISKELE, iskele",
            "ıskele, iskele",
            "Beşiktaş Iskelesi, besiktas iskelesi",
            "ÇIĞLI ĞÜŞÖÇ, cigli gusoc",
            "Hakkâri, hakkari",
            "'  Liman -3  (Ek.Alan) ', liman 3 ek alan",
            "'...', ''"
    })
    void isWhatAnyKeyboardWrites(String text, String folded) {
        Locale previous = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
        try {
            assertThat(FoldedText.of(text)).isEqualTo(folded);
        } finally {
            Locale.setDefault(previous);
        }
    }
}
