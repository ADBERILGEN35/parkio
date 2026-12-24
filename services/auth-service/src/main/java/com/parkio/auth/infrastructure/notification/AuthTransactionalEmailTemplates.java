package com.parkio.auth.infrastructure.notification;

import com.parkio.auth.domain.EmailLocale;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/**
 * Branded TR/EN transactional email bodies for auth-service.
 * Visual conventions match waitlist emails (logo, card, brand blue CTA, support footer)
 * without coupling to gateway-service — shared public logo URL only.
 */
final class AuthTransactionalEmailTemplates {

    static final String LOGO_URL = "https://parkio.dev/assets/parkio-logo.png";
    static final String BRAND_BLUE = "#0769fd";

    private AuthTransactionalEmailTemplates() {}

    static Copy verification(EmailLocale locale, String verifyUrl) {
        // TTL copy must match parkio.security.email-verification.token-ttl default PT24H.
        if (locale == EmailLocale.EN) {
            return new Copy(
                    locale.code(),
                    "Verify your Parkio application account",
                    "Verify your Parkio application account",
                    "Application account verification",
                    "This email verifies the email address for your Parkio application account — not a waitlist signup.",
                    "Open the page and complete verification to activate sign-in. This link expires in 24 hours.",
                    "Verify application account",
                    "Or open this verification page:",
                    "If you did not create a Parkio application account, ignore this email.",
                    "Parkio · parkio.dev · Reply: info@parkio.dev",
                    verifyUrl);
        }
        return new Copy(
                locale.code(),
                "Parkio uygulama hesabınızı doğrulayın",
                "Parkio uygulama hesabınızı doğrulayın",
                "Uygulama hesabı doğrulama",
                "Bu e-posta, Parkio uygulama hesabınızın e-posta adresini doğrular — bekleme listesi kaydı değildir.",
                "Giriş yapabilmek için sayfadaki doğrulamayı tamamlayın. Bu bağlantının süresi 24 saat içinde dolar.",
                "Uygulama hesabını doğrula",
                "Ya da bu doğrulama sayfasını açın:",
                "Parkio uygulama hesabı oluşturmadıysanız bu e-postayı yok sayın.",
                "Parkio · parkio.dev · Yanıt: info@parkio.dev",
                verifyUrl);
    }

    /** @param untilNextMail zero, or for how long this is the last mail to the address: its link lives until then */
    static Copy passwordReset(EmailLocale locale, String resetUrl, Duration untilNextMail) {
        // TTL copy must match parkio.security.password-reset.token-ttl default PT1H.
        if (locale == EmailLocale.EN) {
            return new Copy(
                    locale.code(),
                    "Reset your Parkio password",
                    "Reset your Parkio password",
                    "Password reset",
                    "We received a request to reset the password for your Parkio application account.",
                    "Choose a new password on the page. "
                            + linkLife(locale, untilNextMail, "This link expires in 1 hour for your security."),
                    "Reset password",
                    "Or open this password reset page:",
                    "If you did not request a password reset, ignore this email.",
                    "Parkio · parkio.dev · Reply: info@parkio.dev",
                    resetUrl);
        }
        return new Copy(
                locale.code(),
                "Parkio şifrenizi sıfırlayın",
                "Parkio şifrenizi sıfırlayın",
                "Şifre sıfırlama",
                "Parkio uygulama hesabınız için bir şifre sıfırlama isteği aldık.",
                "Sayfada yeni bir şifre seçin. "
                        + linkLife(locale, untilNextMail, "Güvenliğiniz için bu bağlantının süresi 1 saat içinde dolar."),
                "Şifreyi sıfırla",
                "Ya da bu şifre sıfırlama sayfasını açın:",
                "Şifre sıfırlama talebinde bulunmadıysanız bu e-postayı yok sayın.",
                "Parkio · parkio.dev · Yanıt: info@parkio.dev",
                resetUrl);
    }

    /**
     * D-D3 amendment (b, c): an unverified account that was registered again with another password keeps no
     * password; the mailbox owner finishes the registration by choosing one. The link is a password-reset link.
     *
     * @param untilNextMail as in {@link #passwordReset}
     */
    static Copy finishRegistration(EmailLocale locale, String resetUrl, Duration untilNextMail) {
        // TTL copy must match parkio.security.password-reset.token-ttl default PT1H.
        if (locale == EmailLocale.EN) {
            return new Copy(
                    locale.code(),
                    "Finish your Parkio registration: choose a password",
                    "Finish your registration: choose a password",
                    "Application account registration",
                    "Someone, perhaps you, registered a Parkio application account with this email address. To keep the account safe, it has no password until the owner of this mailbox chooses one.",
                    "Choose a password on the page to finish your registration and confirm this address. "
                            + linkLife(locale, untilNextMail, "This link expires in 1 hour; you can ask for a new one with \"Forgot password\" on the sign-in page."),
                    "Choose a password",
                    "Or open this page:",
                    "If you did not register with Parkio, ignore this email: without a password chosen here, nobody can sign in to this account.",
                    "Parkio · parkio.dev · Reply: info@parkio.dev",
                    resetUrl);
        }
        return new Copy(
                locale.code(),
                "Parkio kaydınızı tamamlayın: bir şifre belirleyin",
                "Kaydınızı tamamlayın: bir şifre belirleyin",
                "Uygulama hesabı kaydı",
                "Biri, belki siz, bu e-posta adresiyle bir Parkio uygulama hesabı oluşturdu. Hesabın güvenliği için bu e-posta kutusunun sahibi bir şifre belirleyene kadar hesapta şifre yok.",
                "Kaydınızı tamamlamak ve bu adresi doğrulamak için sayfada bir şifre belirleyin. "
                        + linkLife(locale, untilNextMail, "Bu bağlantının süresi 1 saat içinde dolar; giriş sayfasındaki \"Şifremi unuttum\" ile yenisini isteyebilirsiniz."),
                "Şifre belirle",
                "Ya da bu sayfayı açın:",
                "Parkio'ya kayıt olmadıysanız bu e-postayı yok sayın: burada bir şifre belirlenmeden kimse bu hesaba giriş yapamaz.",
                "Parkio · parkio.dev · Yanıt: info@parkio.dev",
                resetUrl);
    }

    /** The hours are rounded down, so that the mail never promises more than the link keeps. */
    private static String linkLife(EmailLocale locale, Duration untilNextMail, String usualLife) {
        long hours = untilNextMail.toHours();
        if (hours == 0) {
            return usualLife;
        }
        return locale == EmailLocale.EN
                ? "We cannot send more emails to this address for now, so this link works for " + hours
                        + (hours == 1 ? " hour" : " hours")
                        + ". After that you can ask for a new one with \"Forgot password\" on the sign-in page."
                : "Bu adrese şimdilik başka e-posta gönderemiyoruz; bu yüzden bu bağlantı " + hours
                        + " saat geçerlidir. Sonra giriş sayfasındaki \"Şifremi unuttum\" ile yenisini isteyebilirsiniz.";
    }

    /**
     * D-D1: someone registered with an address that already has an account. No link: the mail only says what
     * happened and where to go, so forwarding it or a preview opening it does nothing.
     */
    static Copy accountExists(EmailLocale locale) {
        if (locale == EmailLocale.EN) {
            return new Copy(
                    locale.code(),
                    "You already have a Parkio application account",
                    "You already have a Parkio application account",
                    "Registration attempt",
                    "Someone, perhaps you, tried to create a Parkio application account with this email address. This address already has an account, so no new account was created.",
                    "Sign in with this address. If you do not remember your password, choose \"Forgot password\" on the sign-in page.",
                    null,
                    null,
                    "If this was not you, you can ignore this email: your account has not changed.",
                    "Parkio · parkio.dev · Reply: info@parkio.dev",
                    null);
        }
        return new Copy(
                locale.code(),
                "Zaten bir Parkio uygulama hesabınız var",
                "Zaten bir Parkio uygulama hesabınız var",
                "Kayıt denemesi",
                "Biri, belki siz, bu e-posta adresiyle bir Parkio uygulama hesabı oluşturmayı denedi. Bu adresin zaten bir hesabı olduğu için yeni hesap oluşturulmadı.",
                "Bu adresle giriş yapın. Şifrenizi hatırlamıyorsanız giriş sayfasında \"Şifremi unuttum\" seçeneğini kullanın.",
                null,
                null,
                "Bu siz değilseniz bu e-postayı yok sayabilirsiniz: hesabınızda bir değişiklik yapılmadı.",
                "Parkio · parkio.dev · Yanıt: info@parkio.dev",
                null);
    }

    static String renderText(Copy copy) {
        StringBuilder text = new StringBuilder();
        text.append(copy.heading()).append("\n\n");
        text.append(copy.body()).append("\n\n");
        if (copy.instruction() != null) {
            text.append(copy.instruction()).append("\n\n");
        }
        if (copy.actionUrl() != null) {
            text.append(copy.fallbackIntro()).append("\n");
            text.append(copy.actionUrl()).append("\n\n");
        }
        text.append(copy.ignoreNote()).append("\n\n");
        text.append(copy.footer());
        return text.toString();
    }

    static String renderHtml(Copy copy) {
        StringBuilder html = new StringBuilder();
        html.append("<!DOCTYPE html><html lang=\"").append(copy.lang())
                .append("\"><head><meta charset=\"utf-8\"><title>")
                .append(escapeHtml(copy.subject()))
                .append("</title></head><body style=\"margin:0;padding:0;background:#f4f7fb;\">");
        // Again on the content: many mail programs keep only what is inside the body.
        html.append("<div lang=\"").append(copy.lang())
                .append("\" style=\"font-family:Segoe UI,Helvetica,Arial,sans-serif;line-height:1.55;color:#0b1730;")
                .append("max-width:560px;margin:0 auto;padding:28px 20px;background:#ffffff;\">");
        html.append("<div style=\"margin:0 0 20px\">")
                .append("<img src=\"")
                .append(escapeHtml(LOGO_URL))
                .append("\" alt=\"Parkio\" width=\"48\" height=\"48\" ")
                .append("style=\"display:block;border:0;border-radius:12px;\">")
                .append("</div>");
        html.append("<p style=\"margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.04em;color:")
                .append(BRAND_BLUE)
                .append("\">")
                .append(escapeHtml(copy.preheader()))
                .append("</p>");
        html.append("<h1 style=\"font-size:22px;line-height:1.25;margin:0 0 14px;color:#0b1730\">")
                .append(escapeHtml(copy.heading()))
                .append("</h1>");
        html.append("<p style=\"margin:0 0 16px;color:#52627b\">")
                .append(escapeHtml(copy.body()))
                .append("</p>");
        if (copy.instruction() != null) {
            html.append("<p style=\"margin:0 0 18px;color:#52627b\">")
                    .append(escapeHtml(copy.instruction()))
                    .append("</p>");
        }
        if (copy.actionUrl() != null && copy.cta() != null) {
            html.append("<p style=\"margin:0 0 22px\">")
                    .append("<a href=\"")
                    .append(escapeHtml(copy.actionUrl()))
                    .append("\" style=\"display:inline-block;background:")
                    .append(BRAND_BLUE)
                    .append(";color:#ffffff;text-decoration:none;padding:14px 22px;")
                    .append("border-radius:10px;font-weight:700\">")
                    .append(escapeHtml(copy.cta()))
                    .append("</a></p>");
            html.append("<p style=\"margin:0 0 16px;font-size:13px;color:#52627b\">")
                    .append(escapeHtml(copy.fallbackIntro()))
                    .append("<br><a href=\"")
                    .append(escapeHtml(copy.actionUrl()))
                    .append("\" style=\"color:")
                    .append(BRAND_BLUE)
                    .append(";word-break:break-all\">")
                    .append(escapeHtml(copy.actionUrl()))
                    .append("</a></p>");
        }
        html.append("<p style=\"margin:0 0 18px;font-size:13px;color:#52627b\">")
                .append(escapeHtml(copy.ignoreNote()))
                .append("</p>");
        html.append("<p style=\"margin:24px 0 0;padding-top:16px;border-top:1px solid #edf1f5;")
                .append("font-size:12px;color:#52627b\">")
                .append(escapeHtml(copy.footer()))
                .append("</p>");
        html.append("</div></body></html>");
        return html.toString();
    }

    /** Appends {@code token} and {@code lang} so the SPA can match registration locale. */
    static String pageUrl(String base, String rawToken, EmailLocale locale) {
        String separator = base.contains("?") ? "&" : "?";
        return base
                + separator
                + "token="
                + URLEncoder.encode(rawToken, StandardCharsets.UTF_8)
                + "&lang="
                + locale.code();
    }

    static String escapeHtml(String value) {
        if (value == null) {
            return "";
        }
        return value
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }

    record Copy(
            String lang,
            String subject,
            String heading,
            String preheader,
            String body,
            String instruction,
            String cta,
            String fallbackIntro,
            String ignoreNote,
            String footer,
            String actionUrl) {}
}
