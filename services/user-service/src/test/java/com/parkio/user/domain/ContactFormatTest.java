package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.user.domain.exception.InvalidFieldException;
import java.util.Locale;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * The phone and plate rule, row for row the case table of packages/validation ("phone and plate rule" in
 * user.test.ts): input, normalised form, valid. Escapes name the characters that are hard to see.
 */
class ContactFormatTest {

    private static final String NBSP = "\u00a0";
    private static final String IDEOGRAPHIC_SPACE = "\u3000";

    static Stream<Arguments> phones() {
        return Stream.of(
                Arguments.of("0 (532) 111-22-33", "05321112233", true),
                Arguments.of("+90 532 111 22 33", "+905321112233", true),
                Arguments.of("0532.111.22.33", "05321112233", true),
                Arguments.of("  0532" + NBSP + "111" + IDEOGRAPHIC_SPACE + "22\t33  ", "05321112233", true),
                Arguments.of("", "", true),
                Arguments.of("   ", "", true),
                Arguments.of("1234567", "1234567", false),
                Arguments.of("12345678", "12345678", true),
                Arguments.of("+12345678", "+12345678", true),
                Arguments.of("123456789012345", "123456789012345", true),
                Arguments.of("1234567890123456", "1234567890123456", false),
                Arguments.of("+1234567", "+1234567", false),
                Arguments.of("++905321112233", "++905321112233", false),
                Arguments.of("90+5321112233", "90+5321112233", false),
                Arguments.of("\uff10\uff15\uff13\uff12\uff11\uff11\uff11\uff12\uff12\uff13\uff13",
                        "\uff10\uff15\uff13\uff12\uff11\uff11\uff11\uff12\uff12\uff13\uff13", false),
                Arguments.of("telefon yok", "telefonyok", false),
                Arguments.of("<b>05321112233</b>", "<b>05321112233</b>", false),
                // Every White_Space character goes; a control or format character that is not one stays.
                Arguments.of("\u000b05321112233\u0085\u2028", "05321112233", true),
                Arguments.of("\u000105321112233", "\u000105321112233", false),
                Arguments.of("0532\u200b1112233", "0532\u200b1112233", false),
                Arguments.of("05321112233\u001f", "05321112233\u001f", false));
    }

    static Stream<Arguments> plates() {
        return Stream.of(
                Arguments.of("34 abc 123", "34ABC123", true),
                Arguments.of("35-a-1", "35A1", true),
                Arguments.of("M-AB.123", "MAB123", true),
                Arguments.of("34" + NBSP + "AB" + IDEOGRAPHIC_SPACE + "12", "34AB12", true),
                Arguments.of("\u0131", "I", false),
                Arguments.of("\u0131i", "II", true),
                Arguments.of("\u0130zmir 35", "\u0130ZMIR35", true),
                Arguments.of("stra\u00dfe", "STRASSE", true),
                Arguments.of("\u00df\u00df\u00df\u00df\u00df", "SSSSSSSSSS", true),
                Arguments.of("\u00df\u00df\u00df\u00df\u00df\u00df", "SSSSSSSSSSSS", false),
                Arguments.of("A", "A", false),
                Arguments.of("AB", "AB", true),
                Arguments.of("1234567890", "1234567890", true),
                Arguments.of("12345678901", "12345678901", false),
                Arguments.of("\uff13\uff14\uff41\uff42\uff11\uff12", "\uff13\uff14\uff21\uff22\uff11\uff12", true),
                Arguments.of("<b>35A1</b>", "<B>35A1</B>", false),
                Arguments.of("34_AB", "34_AB", false),
                Arguments.of("", "", true),
                Arguments.of("  ", "", true),
                Arguments.of("\u000b34ab12\u0085\u2029", "34AB12", true),
                Arguments.of("\u000134AB12", "\u000134AB12", false),
                Arguments.of("34\u200bAB12", "34\u200bAB12", false),
                Arguments.of("\u00ad34AB12", "\u00ad34AB12", false));
    }

    @ParameterizedTest(name = "phone {0} -> {1} (valid {2})")
    @MethodSource("phones")
    void phoneNumbersNormaliseAndValidateAsTheClientsDo(String input, String normalized, boolean valid) {
        assertThat(ContactFormat.normalizePhoneNumber(input)).isEqualTo(normalized);
        assertThat(ContactFormat.isValidPhoneNumber(input)).isEqualTo(valid);
        if (valid) {
            assertThat(ContactFormat.acceptPhoneNumber(input, null)).isEqualTo(normalized.isEmpty() ? null : normalized);
        } else {
            assertThatThrownBy(() -> ContactFormat.acceptPhoneNumber(input, null))
                    .isInstanceOfSatisfying(InvalidFieldException.class,
                            ex -> assertThat(ex.field()).isEqualTo("phoneNumber"));
        }
    }

    @ParameterizedTest(name = "plate {0} -> {1} (valid {2})")
    @MethodSource("plates")
    void platesNormaliseAndValidateAsTheClientsDo(String input, String normalized, boolean valid) {
        assertThat(ContactFormat.normalizePlate(input)).isEqualTo(normalized);
        assertThat(ContactFormat.isValidPlate(input)).isEqualTo(valid);
        if (valid) {
            assertThat(ContactFormat.acceptPlate(input, null)).isEqualTo(normalized.isEmpty() ? null : normalized);
        } else {
            assertThatThrownBy(() -> ContactFormat.acceptPlate(input, null))
                    .isInstanceOfSatisfying(InvalidFieldException.class,
                            ex -> assertThat(ex.field()).isEqualTo("plate"));
        }
    }

    @ParameterizedTest(name = "plate {0} under a Turkish default locale")
    @MethodSource("plates")
    void thePlateRuleDoesNotDependOnTheServerLocale(String input, String normalized, boolean valid) {
        Locale previous = Locale.getDefault();
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"));
            assertThat(ContactFormat.normalizePlate(input)).isEqualTo(normalized);
            assertThat(ContactFormat.isValidPlate(input)).isEqualTo(valid);
        } finally {
            Locale.setDefault(previous);
        }
    }

    @Test
    void aStoredValueSentBackUnchangedIsKeptAndAChangedOneIsChecked() {
        assertThat(ContactFormat.acceptPhoneNumber(" telefon yok ", "telefon yok")).isEqualTo("telefon yok");
        assertThatThrownBy(() -> ContactFormat.acceptPhoneNumber("telefon yok!", "telefon yok"))
                .isInstanceOf(InvalidFieldException.class);
        assertThat(ContactFormat.acceptPhoneNumber("0 (532) 111-22-33", "telefon yok")).isEqualTo("05321112233");
        assertThat(ContactFormat.acceptPlate("<b>35A1</b>", "<b>35A1</b>")).isEqualTo("<b>35A1</b>");
        assertThatThrownBy(() -> ContactFormat.acceptPlate("<i>35A1</i>", null))
                .isInstanceOf(InvalidFieldException.class);
        assertThat(ContactFormat.acceptPlate("", null)).isNull();
    }

    @Test
    void theStoredValueIsComparedAfterRemovingWhiteSpaceAtTheEdgesOnly() {
        assertThat(ContactFormat.acceptPlate(NBSP + "34 ABC 123" + IDEOGRAPHIC_SPACE, "34 ABC 123"))
                .isEqualTo("34 ABC 123");
        // Not a match: the case differs, so it is a changed value, normalised by the rule.
        assertThat(ContactFormat.acceptPlate("34 abc 123", "34 ABC 123")).isEqualTo("34ABC123");
        // A control character that is not White_Space is neither removed nor equal to the stored value.
        assertThatThrownBy(() -> ContactFormat.acceptPhoneNumber("\u000105321112233", "05321112233"))
                .isInstanceOf(InvalidFieldException.class);
        assertThatThrownBy(() -> ContactFormat.acceptPlate("34AB\u200b12", null))
                .isInstanceOf(InvalidFieldException.class);
    }

    @Test
    void emptyingAStoredValueClearsIt() {
        assertThat(ContactFormat.acceptPhoneNumber("  ", "05321112233")).isNull();
        assertThat(ContactFormat.acceptPlate("", "34ABC123")).isNull();
    }
}
