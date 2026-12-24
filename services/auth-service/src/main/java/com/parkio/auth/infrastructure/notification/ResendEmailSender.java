package com.parkio.auth.infrastructure.notification;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.EmailLocale;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import javax.net.ssl.SSLHandshakeException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/** Resend-backed transactional email sender. Auth flows depend only on sender ports. */
@Component
@ConditionalOnProperty(prefix = "parkio.email", name = "provider", havingValue = "resend")
public class ResendEmailSender
        implements EmailVerificationSender, PasswordResetEmailSender, AccountExistsNoticeSender {

    private static final Logger log = LoggerFactory.getLogger(ResendEmailSender.class);

    private final RestClient resend;
    private final TransactionalEmailProperties email;
    private final EmailDeliveryMetrics metrics;
    private final String verificationUrl;
    private final String resetUrl;
    private final LoginThrottleKeys keys;

    /** With a per-process log pseudonym key (tests). */
    public ResendEmailSender(RestClient resendRestClient,
                             TransactionalEmailProperties email,
                             EmailDeliveryMetrics metrics,
                             String verificationUrl,
                             String resetUrl) {
        this(resendRestClient, email, metrics, verificationUrl, resetUrl, LoginThrottleKeys.ephemeral());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ResendEmailSender(RestClient resendRestClient,
                             TransactionalEmailProperties email,
                             EmailDeliveryMetrics metrics,
                             @org.springframework.beans.factory.annotation.Value(
                                     "${parkio.security.email-verification.url:http://localhost:5173/verify-email}")
                                     String verificationUrl,
                             @org.springframework.beans.factory.annotation.Value(
                                     "${parkio.security.password-reset.url:http://localhost:5173/reset-password}")
                                     String resetUrl,
                             LoginThrottleKeys keys) {
        this.keys = keys;
        this.resend = resendRestClient;
        this.email = email;
        this.metrics = metrics;
        this.verificationUrl = verificationUrl;
        this.resetUrl = resetUrl;
    }

    /**
     * Reserved PRIV-001A operator acceptance domain ({@code @priv001a.parkio.invalid}).
     * Skipping Resend here prevents real-provider delivery / billing for synthetic
     * principals. This is <strong>not</strong> an email-verification bypass: accounts
     * remain {@code PENDING_VERIFICATION} until the operator harness performs its
     * allowlisted verification-state mutation (or a real token is verified).
     */
    static final String PRIV001A_SYNTHETIC_EMAIL_SUFFIX = "@priv001a.parkio.invalid";

    static boolean isPriv001aSyntheticEmail(String email) {
        if (email == null || email.isBlank()) {
            return false;
        }
        String normalized = email.trim().toLowerCase(java.util.Locale.ROOT);
        return normalized.endsWith(PRIV001A_SYNTHETIC_EMAIL_SUFFIX)
                && normalized.matches("^priv001a-[a-z0-9]{6,64}@priv001a\\.parkio\\.invalid$");
    }

    @Override
    public void sendVerificationLink(String recipientEmail, String rawToken, EmailLocale locale) {
        if (isPriv001aSyntheticEmail(recipientEmail)) {
            metrics.verificationSent();
            log.info(
                    "Skipping Resend for PRIV-001A synthetic principal; template=email_verification, emailRef={}",
                    emailRef(recipientEmail));
            return;
        }
        String link = AuthTransactionalEmailTemplates.pageUrl(verificationUrl, rawToken, locale);
        AuthTransactionalEmailTemplates.Copy copy = AuthTransactionalEmailTemplates.verification(locale, link);
        send(
                "email_verification",
                recipientEmail,
                rawToken,
                copy.subject(),
                AuthTransactionalEmailTemplates.renderText(copy),
                AuthTransactionalEmailTemplates.renderHtml(copy));
        metrics.verificationSent();
    }

    @Override
    public void sendResetLink(String recipientEmail, String rawToken, EmailLocale locale) {
        sendPasswordLink(recipientEmail, rawToken, locale, false, Duration.ZERO);
    }

    @Override
    public void sendFinishRegistrationLink(String recipientEmail, String rawToken, EmailLocale locale) {
        sendPasswordLink(recipientEmail, rawToken, locale, true, Duration.ZERO);
    }

    @Override
    public void sendLastLinkForNow(String recipientEmail, String rawToken, EmailLocale locale,
                                   boolean finishRegistration, Duration validFor) {
        sendPasswordLink(recipientEmail, rawToken, locale, finishRegistration, validFor);
    }

    private void sendPasswordLink(String recipientEmail, String rawToken, EmailLocale locale,
                                  boolean finishRegistration, Duration untilNextMail) {
        String template = finishRegistration ? "finish_registration" : "password_reset";
        if (isPriv001aSyntheticEmail(recipientEmail)) {
            log.info("Skipping Resend for PRIV-001A synthetic principal; template={}, emailRef={}",
                    template, emailRef(recipientEmail));
            return;
        }
        String link = AuthTransactionalEmailTemplates.pageUrl(resetUrl, rawToken, locale);
        AuthTransactionalEmailTemplates.Copy copy = finishRegistration
                ? AuthTransactionalEmailTemplates.finishRegistration(locale, link, untilNextMail)
                : AuthTransactionalEmailTemplates.passwordReset(locale, link, untilNextMail);
        send(
                template,
                recipientEmail,
                rawToken,
                copy.subject(),
                AuthTransactionalEmailTemplates.renderText(copy),
                AuthTransactionalEmailTemplates.renderHtml(copy));
    }

    @Override
    public void sendAccountExistsNotice(String recipientEmail, EmailLocale locale) {
        if (isPriv001aSyntheticEmail(recipientEmail)) {
            log.info(
                    "Skipping Resend for PRIV-001A synthetic principal; template=account_exists, emailRef={}",
                    emailRef(recipientEmail));
            return;
        }
        AuthTransactionalEmailTemplates.Copy copy = AuthTransactionalEmailTemplates.accountExists(locale);
        // No token: each notice is its own message (the registration cooldown bounds how often one is sent).
        send(
                "account_exists",
                recipientEmail,
                java.util.UUID.randomUUID().toString(),
                copy.subject(),
                AuthTransactionalEmailTemplates.renderText(copy),
                AuthTransactionalEmailTemplates.renderHtml(copy));
    }

    private void send(
            String template,
            String recipientEmail,
            String rawToken,
            String subject,
            String text,
            String html) {
        String idempotencyKey = idempotencyKey(template, rawToken);
        try {
            resend.post()
                    .uri("/emails")
                    .header("Idempotency-Key", idempotencyKey)
                    .body(ResendEmailRequest.create(
                            email.getFrom(), recipientEmail, email.getReplyTo(), subject, text, html))
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, response) -> {
                        throw failureFor(response.getStatusCode());
                    })
                    .toBodilessEntity();
            metrics.emailSent();
            log.info("Transactional email accepted; provider=resend, template={}, emailRef={}",
                    template, emailRef(recipientEmail));
        } catch (EmailDeliveryException ex) {
            metrics.emailFailed();
            log.warn("Transactional email rejected; provider=resend, template={}, emailRef={}, reason={}",
                    template, emailRef(recipientEmail), ex.getMessage());
            throw ex;
        } catch (RestClientException ex) {
            metrics.emailFailed();
            log.warn("Transactional email failed; provider=resend, template={}, emailRef={}, exception={}",
                    template, emailRef(recipientEmail), ex.getClass().getSimpleName());
            if (hadNoConnection(ex)) {
                throw EmailDeliveryException.notConnected("No connection to Resend", ex);
            }
            // No answer was read (time-out, broken connection): the provider may have taken the message.
            throw new EmailDeliveryException("Resend transactional email delivery failed", ex);
        }
    }

    /** The request was never sent. A connection that takes too long is a time-out here, which can also come later. */
    private static boolean hadNoConnection(RestClientException ex) {
        Throwable cause = ex.getCause();
        return cause instanceof ConnectException
                || cause instanceof NoRouteToHostException
                || cause instanceof UnknownHostException
                || cause instanceof SSLHandshakeException;
    }

    /**
     * Stable per exact send attempt for a given template and raw token. Retries of that same pair reuse the
     * provider response (24h). A new registration or resend that mints a different token intentionally uses a
     * new key. The token is random, so the recipient adds nothing and is left out (AUTHINF-11: the key reaches
     * the provider, and a plain hash of an address can be confirmed by hashing guesses). Fingerprint is a
     * truncated SHA-256 of the raw token, never the raw token itself.
     */
    static String idempotencyKey(String template, String rawToken) {
        return "auth/" + template + "/" + tokenFingerprint(rawToken);
    }

    /**
     * An error status says the provider did not take the message, except 502, 504 and 524: a proxy in front of
     * the provider sends those, so the message may still have gone out, as after a time-out.
     */
    static boolean saysNothingWasSent(HttpStatusCode status) {
        int code = status.value();
        return status.isError() && code != 502 && code != 504 && code != 524;
    }

    private static EmailDeliveryException failureFor(HttpStatusCode status) {
        String answer = "status " + status.value() + " (" + statusClass(status) + ")";
        return saysNothingWasSent(status)
                ? EmailDeliveryException.refused("Resend rejected transactional email with " + answer)
                : new EmailDeliveryException("Resend transactional email delivery failed with " + answer, null);
    }

    private static String statusClass(HttpStatusCode status) {
        int code = status.value();
        if (code == 401 || code == 403) {
            return "auth";
        }
        if (code == 429) {
            return "rate_limited";
        }
        if (code >= 500) {
            return "provider_5xx";
        }
        if (code >= 400) {
            return "client_4xx";
        }
        return "other";
    }

    /** A keyed pseudonym of the address for logs (AUTHINF-11). */
    private String emailRef(String email) {
        return keys.logPseudonym(email);
    }

    private static String tokenFingerprint(String rawToken) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(rawToken.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest, 0, 8);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    private record ResendEmailRequest(
            String from,
            List<String> to,
            @JsonProperty("reply_to")
            String replyTo,
            String subject,
            String text,
            String html) {

        static ResendEmailRequest create(String from,
                                         String to,
                                         String replyTo,
                                         String subject,
                                         String text,
                                         String html) {
            return new ResendEmailRequest(from, List.of(to), replyTo, subject, text, html);
        }
    }
}
