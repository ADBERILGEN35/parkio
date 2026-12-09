package com.parkio.auth.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Locale;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** A host with Turkish regional settings must not turn the "I" of an address into a dotless "ı". */
class EmailNormalizationLocaleTest {

    private final Locale original = Locale.getDefault();

    @AfterEach
    void restoreLocale() {
        Locale.setDefault(original);
    }

    @Test
    void anAddressIsLowerCasedTheSameUnderATurkishDefaultLocale() {
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));

        assertThat(AuthUser.normalizeEmail(" IHSAN@EXAMPLE.COM ")).isEqualTo("ihsan@example.com");
        assertThat(EmailLocale.fromNullable("EN")).isEqualTo(EmailLocale.EN);
    }
}
