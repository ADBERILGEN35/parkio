package com.parkio.auth.infrastructure.notification;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.domain.EmailLocale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Local/dev-safe verification sender. Production must keep token logging disabled
 * until an SMTP/provider adapter replaces this implementation.
 */
@Component
@ConditionalOnProperty(prefix = "parkio.email", name = "provider", havingValue = "logging", matchIfMissing = true)
public class LoggingEmailVerificationSender implements EmailVerificationSender {

    private static final Logger log = LoggerFactory.getLogger(LoggingEmailVerificationSender.class);

    private final String verificationUrl;
    private final boolean logRawToken;
    private final EmailDeliveryMetrics metrics;
    private final LoginThrottleKeys keys;

    /** With a per-process log pseudonym key (tests). */
    public LoggingEmailVerificationSender(String url, boolean logRawToken, EmailDeliveryMetrics metrics) {
        this(url, logRawToken, metrics, LoginThrottleKeys.ephemeral());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public LoggingEmailVerificationSender(
            @Value("${parkio.security.email-verification.url:http://localhost:5173/verify-email}") String verificationUrl,
            @Value("${parkio.security.email-verification.log-token:false}") boolean logRawToken,
            EmailDeliveryMetrics metrics,
            LoginThrottleKeys keys) {
        this.keys = keys;
        this.verificationUrl = verificationUrl;
        this.logRawToken = logRawToken;
        this.metrics = metrics;
    }

    @Override
    public void sendVerificationLink(String email, String rawToken, EmailLocale locale) {
        metrics.emailSent();
        metrics.verificationSent();
        if (!logRawToken) {
            log.info("Email verification requested; emailRef={}, locale={}",
                    keys.logPseudonym(email), locale.code());
            return;
        }
        String link = AuthTransactionalEmailTemplates.pageUrl(verificationUrl, rawToken, locale);
        log.info("Email verification link for {}: {} (locale={})", email, link, locale.code());
    }
}
