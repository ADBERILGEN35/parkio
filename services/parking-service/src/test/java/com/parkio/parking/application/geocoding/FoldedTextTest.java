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

    @ParameterizedTest
    @CsvSource({
            "bostanli, bostanci, true", // another letter
            "alsncak, alsancak, true", // one too few
            "bostanlii, bostanli, true", // one too many
            "kadkioy, kadikoy, true", // two that swapped
            "aab, aba, true",
            "taksim, taksim, false",
            "goztepe, gultepe, false",
            "abcd, badc, false",
            "izmir, izmirli, false"
    })
    void oneSlipIsOneLetterOrTwoThatSwapped(String word, String other, boolean oneSlip) {
        assertThat(FoldedText.oneSlipApart(word, other)).isEqualTo(oneSlip);
        assertThat(FoldedText.oneSlipApart(other, word)).isEqualTo(oneSlip);
    }
}
