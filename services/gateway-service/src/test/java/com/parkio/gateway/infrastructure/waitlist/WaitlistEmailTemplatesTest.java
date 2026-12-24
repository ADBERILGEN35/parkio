package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class WaitlistEmailTemplatesTest {

    private static final String CONFIRM = "https://parkio.dev/waitlist/confirm/?token=abc";
    private static final String WITHDRAW = "https://parkio.dev/waitlist/unsubscribe/?token=xyz";

    @ParameterizedTest
    @ValueSource(strings = {"tr", "en"})
    void theConfirmationMailNamesItsLanguageAndIsReadable(String lang) {
        assertReadable(lang, WaitlistEmailTemplates.confirmation(lang, CONFIRM, WITHDRAW));
    }

    @ParameterizedTest
    @ValueSource(strings = {"tr", "en"})
    void theWithdrawalMailNamesItsLanguageAndIsReadable(String lang) {
        assertReadable(lang, WaitlistEmailTemplates.withdrawal(lang));
    }

    /** Without a language a screen reader takes its own voice, and CSS capitals turn "listesi" into "LISTESI". */
    private static void assertReadable(String lang, WaitlistEmailTemplates.Copy copy) {
        assertThat(WaitlistEmailTemplates.renderHtml(copy))
                .startsWith("<!DOCTYPE html><html lang=\"" + lang + "\"><head><meta charset=\"utf-8\"><title>"
                        + WaitlistEmailTemplates.escapeHtml(copy.subject()) + "</title></head><body ")
                .as("many mail programs keep only what is inside the body").contains("<div lang=\"" + lang + "\" ")
                .doesNotContain("text-transform")
                .as("this grey has 3.23 : 1 on white, small text needs 4.5 : 1").doesNotContain("#8490a3");
    }

    @Test
    void theMailsCallTheListByOneNameAndExplainNoMailProgram() {
        for (WaitlistEmailTemplates.Copy copy : List.of(
                WaitlistEmailTemplates.confirmation("tr", CONFIRM, WITHDRAW), WaitlistEmailTemplates.withdrawal("tr"))) {
            assertThat(copy.subject() + copy.cta() + WaitlistEmailTemplates.renderText(copy))
                    .contains("bekleme listesi").doesNotContain("bildirim", "aboneli", "Listede kalmak", "önizleme");
        }
        for (WaitlistEmailTemplates.Copy copy : List.of(
                WaitlistEmailTemplates.confirmation("en", CONFIRM, WITHDRAW), WaitlistEmailTemplates.withdrawal("en"))) {
            assertThat(copy.subject() + copy.cta() + WaitlistEmailTemplates.renderText(copy))
                    .contains("waitlist").doesNotContain("notification", "subscription", "stay on the list", "previews");
        }
    }

    @Test
    void confirmationTurkishIncludesBrandingAndLocaleLinks() {
        WaitlistEmailTemplates.Copy copy = WaitlistEmailTemplates.confirmation(
                "tr",
                "https://parkio.dev/waitlist/confirm/?token=abc&lang=tr",
                "https://parkio.dev/waitlist/unsubscribe/?token=xyz&lang=tr");
        String html = WaitlistEmailTemplates.renderHtml(copy);
        String text = WaitlistEmailTemplates.renderText(copy);

        assertThat(copy.subject()).contains("bekleme listesi");
        assertThat(html).contains(WaitlistEmailTemplates.LOGO_URL);
        assertThat(html).contains(WaitlistEmailTemplates.BRAND_BLUE);
        assertThat(html).contains("Bekleme listesi kaydını onayla");
        assertThat(html).contains("lang=tr");
        assertThat(html).doesNotContain("<script");
        assertThat(text).contains("yok sayın");
        assertThat(text).contains("token=abc");
    }

    @Test
    void confirmationEnglishFallsBackFromUnsupportedLocale() {
        WaitlistEmailTemplates.Copy copy = WaitlistEmailTemplates.confirmation(
                "en",
                "https://parkio.dev/waitlist/confirm/?token=abc&lang=en",
                "https://parkio.dev/waitlist/unsubscribe/?token=xyz&lang=en");
        assertThat(copy.subject()).contains("waitlist signup");
        assertThat(WaitlistEmailTemplates.renderHtml(copy)).contains("Confirm waitlist signup");
        assertThat(WaitlistEmailTemplates.normalizeLocale("de")).isEqualTo("tr");
        assertThat(WaitlistEmailTemplates.normalizeLocale(null)).isEqualTo("tr");
    }

    @Test
    void pageUrlAppendsTokenAndLangWithoutLoggingSecrets() {
        String url = WaitlistEmailTemplates.pageUrl("https://parkio.dev/waitlist/confirm/", "tok+en", "en");
        assertThat(url).isEqualTo("https://parkio.dev/waitlist/confirm/?token=tok%2Ben&lang=en");
    }

    @Test
    void escapeHtmlPreventsInjectionInDynamicSlots() {
        assertThat(WaitlistEmailTemplates.escapeHtml("<img src=x onerror=alert(1)>"))
                .isEqualTo("&lt;img src=x onerror=alert(1)&gt;");
    }
}
