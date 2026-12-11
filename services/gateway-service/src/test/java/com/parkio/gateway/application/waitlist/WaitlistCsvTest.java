package com.parkio.gateway.application.waitlist;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class WaitlistCsvTest {

    @Test
    void delimiterIsASemicolonOnlyForTurkish() {
        for (String lang : new String[] {"tr", "TR", "Tr", "tr-TR", "tr_TR", " tr "}) {
            assertThat(WaitlistCsv.delimiterFor(lang)).as(lang).isEqualTo(';');
        }
        for (String lang : new String[] {null, "", "en", "en-US", "trx", "de-TR", "t"}) {
            assertThat(WaitlistCsv.delimiterFor(lang)).as(String.valueOf(lang)).isEqualTo(',');
        }
    }

    @Test
    void cellsStayQuotedSoAnyDelimiterInsideAValueIsSafe() {
        assertThat(WaitlistCsv.cell("Eskisehir; Merkez")).isEqualTo("\"Eskisehir; Merkez\"");
        assertThat(WaitlistCsv.cell("Eskisehir, Merkez")).isEqualTo("\"Eskisehir, Merkez\"");
        assertThat(WaitlistCsv.cell("a\nb")).isEqualTo("\"a\nb\"");
    }

    @Test
    void quotesAndEscapesQuotes() {
        assertThat(WaitlistCsv.cell("a\"b")).isEqualTo("\"a\"\"b\"");
        assertThat(WaitlistCsv.cell(null)).isEqualTo("\"\"");
        assertThat(WaitlistCsv.cell("")).isEqualTo("\"\"");
    }

    @Test
    void prefixesFormulaInjectionPrefixes() {
        assertThat(WaitlistCsv.cell("=CMD()")).isEqualTo("\"'=CMD()\"");
        assertThat(WaitlistCsv.cell("+1+1")).isEqualTo("\"'+1+1\"");
        assertThat(WaitlistCsv.cell("-1+1")).isEqualTo("\"'-1+1\"");
        assertThat(WaitlistCsv.cell("@SUM(A1)")).isEqualTo("\"'@SUM(A1)\"");
        assertThat(WaitlistCsv.cell("=HYPERLINK(\"http://x\")")).isEqualTo("\"'=HYPERLINK(\"\"http://x\"\")\"");
        // fullName cells use the same formula-injection guard as email/city.
        assertThat(WaitlistCsv.cell("=cmd|' /C calc'!A0")).startsWith("\"'");
    }
}
