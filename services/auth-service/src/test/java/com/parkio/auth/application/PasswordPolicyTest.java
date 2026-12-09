package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import org.junit.jupiter.api.Test;

class PasswordPolicyTest {

    private final PasswordPolicy policy = new PasswordPolicy();

    @Test
    void acceptsSeventyTwoBytesAscii() {
        assertThatCode(() -> policy.validate("Aa1" + "x".repeat(69))).doesNotThrowAnyException();
    }

    @Test
    void acceptsSeventyTwoBytesOfMultibyteText() {
        assertThatCode(() -> policy.validate("Aa1" + "ş".repeat(34) + "x")).doesNotThrowAnyException();
    }

    @Test
    void rejectsSeventyThreeBytesAscii() {
        assertTooLong("Aa1" + "x".repeat(70));
    }

    @Test
    void rejectsSeventyThreeBytesOfMultibyteTextUnderTheCharacterLimit() {
        assertTooLong("Aa1" + "ş".repeat(35));
    }

    @Test
    void stillRejectsWeakPasswordsWithinTheByteBound() {
        assertThatThrownBy(() -> policy.validate("short1A"))
                .isInstanceOf(AuthException.class)
                .extracting(ex -> ((AuthException) ex).errorCode())
                .isEqualTo(AuthErrorCode.WEAK_PASSWORD);
    }

    /** A letter counts in its case whatever its alphabet: Turkish İ and Ş are upper-case letters like A. */
    @Test
    void acceptsATurkishLetterAsTheOnlyUpperCaseLetter() {
        assertThatCode(() -> policy.validate("İzmir35parkio")).doesNotThrowAnyException();
        assertThatCode(() -> policy.validate("Şifre1234567")).doesNotThrowAnyException();
    }

    @Test
    void acceptsATurkishLetterAsTheOnlyLowerCaseLetter() {
        assertThatCode(() -> policy.validate("PARKIO35IZMIRş")).doesNotThrowAnyException();
        assertThatCode(() -> policy.validate("PARKIO35IZMIRı")).doesNotThrowAnyException();
    }

    @Test
    void stillRequiresBothCasesWhenTheLettersAreTurkish() {
        assertWeak("şifre1234567ığ");
        assertWeak("ŞİFRE1234567ĞÜ");
    }

    private void assertWeak(String password) {
        assertThatThrownBy(() -> policy.validate(password))
                .isInstanceOf(AuthException.class)
                .extracting(ex -> ((AuthException) ex).errorCode())
                .isEqualTo(AuthErrorCode.WEAK_PASSWORD);
    }

    private void assertTooLong(String password) {
        assertThatThrownBy(() -> policy.validate(password))
                .isInstanceOf(AuthException.class)
                .extracting(ex -> ((AuthException) ex).errorCode())
                .isEqualTo(AuthErrorCode.PASSWORD_TOO_LONG);
    }
}
