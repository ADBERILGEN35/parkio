package com.parkio.auth.infrastructure.notification;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.domain.EmailLocale;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

class AuthTransactionalEmailTemplatesTest {

    private static final String LINK = "https://app.parkio.dev/page?token=x";

    static Stream<Arguments> everyMail() {
        return Arrays.stream(EmailLocale.values()).flatMap(locale -> Stream.of(
                Arguments.of("verification", locale, AuthTransactionalEmailTemplates.verification(locale, LINK)),
                Arguments.of("password reset", locale,
                        AuthTransactionalEmailTemplates.passwordReset(locale, LINK, Duration.ZERO)),
                Arguments.of("last password reset for now", locale,
                        AuthTransactionalEmailTemplates.passwordReset(locale, LINK, Duration.ofHours(17))),
                Arguments.of("finish registration", locale,
                        AuthTransactionalEmailTemplates.finishRegistration(locale, LINK, Duration.ZERO)),
                Arguments.of("account exists", locale, AuthTransactionalEmailTemplates.accountExists(locale))));
    }

    /** Without a language a screen reader takes its own voice, and CSS capitals turn "Şifre" into "ŞIFRE". */
    @ParameterizedTest(name = "{0} {1}")
    @MethodSource("everyMail")
    void everyMailNamesItsLanguageAndIsReadable(String mail, EmailLocale locale,
                                                AuthTransactionalEmailTemplates.Copy copy) {
        assertThat(AuthTransactionalEmailTemplates.renderHtml(copy))
                .startsWith("<!DOCTYPE html><html lang=\"" + locale.code() + "\"><head><meta charset=\"utf-8\"><title>"
                        + AuthTransactionalEmailTemplates.escapeHtml(copy.subject()) + "</title></head><body ")
                .as("many mail programs keep only what is inside the body").contains("<div lang=\"" + locale.code() + "\" ")
                .doesNotContain("text-transform")
                .as("this grey has 3.23 : 1 on white, small text needs 4.5 : 1").doesNotContain("#8490a3");
        assertThat(AuthTransactionalEmailTemplates.renderText(copy)).doesNotContain("önizleme", "previews");
    }

    @Test
    void verificationTurkishIncludesBrandingAndApplicationAccountWording() {
        String url = AuthTransactionalEmailTemplates.pageUrl(
                "https://app.parkio.dev/verify-email", "tok+en", EmailLocale.TR);
        AuthTransactionalEmailTemplates.Copy copy =
                AuthTransactionalEmailTemplates.verification(EmailLocale.TR, url);
        String html = AuthTransactionalEmailTemplates.renderHtml(copy);
        String text = AuthTransactionalEmailTemplates.renderText(copy);

        assertThat(copy.subject()).contains("uygulama hesab");
        assertThat(copy.body()).contains("bekleme listesi kaydı değildir");
        assertThat(copy.instruction()).contains("24 saat");
        assertThat(html).contains(AuthTransactionalEmailTemplates.LOGO_URL);
        assertThat(html).contains(AuthTransactionalEmailTemplates.BRAND_BLUE);
        assertThat(html).contains("Uygulama hesabını doğrula");
        assertThat(html).contains("lang=tr");
        assertThat(html).doesNotContain("<script");
        assertThat(html).doesNotContain("waitlist");
        assertThat(text).contains("yok sayın");
        assertThat(text).contains("token=tok%2Ben");
        assertThat(text).contains("Parkio · parkio.dev");
    }

    @Test
    void verificationEnglishDistinguishesFromWaitlist() {
        String url = AuthTransactionalEmailTemplates.pageUrl(
                "https://app.parkio.dev/verify-email", "abc", EmailLocale.EN);
        AuthTransactionalEmailTemplates.Copy copy =
                AuthTransactionalEmailTemplates.verification(EmailLocale.EN, url);
        String html = AuthTransactionalEmailTemplates.renderHtml(copy);

        assertThat(copy.subject()).contains("application account");
        assertThat(copy.body()).contains("not a waitlist signup");
        assertThat(copy.instruction()).contains("24 hours");
        assertThat(html).contains("Verify application account");
        assertThat(html).contains("lang=en");
        assertThat(html).contains("Reply: info@parkio.dev");
    }

    @Test
    void passwordResetStatesOneHourExpiryFromPolicy() {
        AuthTransactionalEmailTemplates.Copy en =
                AuthTransactionalEmailTemplates.passwordReset(
                        EmailLocale.EN, "https://app.parkio.dev/reset-password?token=x&lang=en", Duration.ZERO);
        AuthTransactionalEmailTemplates.Copy tr =
                AuthTransactionalEmailTemplates.passwordReset(
                        EmailLocale.TR, "https://app.parkio.dev/reset-password?token=x&lang=tr", Duration.ZERO);
        assertThat(en.instruction()).contains("1 hour");
        assertThat(tr.instruction()).contains("1 saat");
    }

    /** Asking for another mail brings none until then, so the last one names the longer life of its link and says why. */
    @Test
    void theLastMailForNowNamesTheLifeOfItsLink() {
        Duration untilNextMail = Duration.ofHours(18).minusSeconds(1);
        for (AuthTransactionalEmailTemplates.Copy en : List.of(
                AuthTransactionalEmailTemplates.passwordReset(EmailLocale.EN, LINK, untilNextMail),
                AuthTransactionalEmailTemplates.finishRegistration(EmailLocale.EN, LINK, untilNextMail))) {
            assertThat(en.instruction()).contains("cannot send more emails", "this link works for 17 hours")
                    .doesNotContain("1 hour");
        }
        for (AuthTransactionalEmailTemplates.Copy tr : List.of(
                AuthTransactionalEmailTemplates.passwordReset(EmailLocale.TR, LINK, untilNextMail),
                AuthTransactionalEmailTemplates.finishRegistration(EmailLocale.TR, LINK, untilNextMail))) {
            assertThat(tr.instruction()).contains("başka e-posta gönderemiyoruz", "bu bağlantı 17 saat geçerlidir")
                    .doesNotContain("1 saat");
        }
        assertThat(AuthTransactionalEmailTemplates.passwordReset(EmailLocale.EN, LINK, Duration.ofMinutes(61)).instruction())
                .contains("works for 1 hour.");
    }

    /** D-D3 amendment: the choose-a-password mail carries the reset link and says the account has no password yet. */
    @Test
    void finishRegistrationAsksForAPasswordInBothLanguages() {
        String link = "https://parkio.dev/reset-password?token=t&lang=en";
        AuthTransactionalEmailTemplates.Copy en =
                AuthTransactionalEmailTemplates.finishRegistration(EmailLocale.EN, link, Duration.ZERO);
        AuthTransactionalEmailTemplates.Copy tr =
                AuthTransactionalEmailTemplates.finishRegistration(EmailLocale.TR, link, Duration.ZERO);

        assertThat(en.subject()).contains("choose a password");
        assertThat(en.instruction()).contains("1 hour");
        assertThat(AuthTransactionalEmailTemplates.renderHtml(en)).contains(link.replace("&", "&amp;"));
        assertThat(AuthTransactionalEmailTemplates.renderText(en)).contains(link);
        assertThat(tr.subject()).contains("şifre belirleyin");
        // #994 review N7: the wording of the Turkish body and button.
        assertThat(tr.body()).contains("bir Parkio uygulama hesabı oluşturdu")
                .contains("bir şifre belirleyene kadar hesapta şifre yok").doesNotContain("kaydı yaptı");
        assertThat(tr.cta()).isEqualTo("Şifre belirle");
        assertThat(tr.ignoreNote()).contains("bir şifre belirlenmeden").doesNotContain("seçil");
        assertThat(tr.instruction()).contains("1 saat");
        assertThat(AuthTransactionalEmailTemplates.renderText(tr)).contains(link);
    }

    @Test
    void pageUrlAppendsTokenAndLang() {
        String url = AuthTransactionalEmailTemplates.pageUrl(
                "https://app.parkio.dev/verify-email", "tok+en", EmailLocale.EN);
        assertThat(url).isEqualTo("https://app.parkio.dev/verify-email?token=tok%2Ben&lang=en");
    }

    @Test
    void escapeHtmlPreventsInjectionInDynamicSlots() {
        assertThat(AuthTransactionalEmailTemplates.escapeHtml("<img src=x onerror=alert(1)>"))
                .isEqualTo("&lt;img src=x onerror=alert(1)&gt;");
    }
}
