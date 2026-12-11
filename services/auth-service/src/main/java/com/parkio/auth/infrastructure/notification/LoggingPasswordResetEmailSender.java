package com.parkio.auth.infrastructure.notification;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.EmailLocale;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Local/dev-safe password reset sender. Production must keep token logging disabled
 * until an SMTP/provider adapter replaces this implementation.
 */
@Component
@ConditionalOnProperty(prefix = "parkio.email", name = "provider", havingValue = "logging", matchIfMissing = true)
public class LoggingPasswordResetEmailSender implements PasswordResetEmailSender {

    private static final Logger log = LoggerFactory.getLogger(LoggingPasswordResetEmailSender.class);

    private final String resetUrl;
    private final boolean logRawToken;
    private final EmailDeliveryMetrics metrics;
    private final LoginThrottleKeys keys;

    /** With a per-process log pseudonym key (tests). */
    public LoggingPasswordResetEmailSender(String url, boolean logRawToken, EmailDeliveryMetrics metrics) {
        this(url, logRawToken, metrics, LoginThrottleKeys.ephemeral());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public LoggingPasswordResetEmailSender(
            @Value("${parkio.security.password-reset.url:http://localhost:5173/reset-password}") String resetUrl,
            @Value("${parkio.security.password-reset.log-token:false}") boolean logRawToken,
            EmailDeliveryMetrics metrics,
            LoginThrottleKeys keys) {
        this.keys = keys;
        this.resetUrl = resetUrl;
        this.logRawToken = logRawToken;
        this.metrics = metrics;
    }

    @Override
    public void sendResetLink(String email, String rawToken, EmailLocale locale) {
        log(email, rawToken, locale, "Password reset");
    }

    @Override
    public void sendFinishRegistrationLink(String email, String rawToken, EmailLocale locale) {
        log(email, rawToken, locale, "Finish registration (choose a password)");
    }

    private void log(String email, String rawToken, EmailLocale locale, String kind) {
        metrics.emailSent();
        if (!logRawToken) {
            log.info("{} requested; emailRef={}, locale={}",
                    kind, keys.logPseudonym(email), locale.code());
            return;
        }
        String separator = resetUrl.contains("?") ? "&" : "?";
        String encoded = URLEncoder.encode(rawToken, StandardCharsets.UTF_8);
        log.info("{} link for {}: {}{}token={} (locale={})",
                kind, email, resetUrl, separator, encoded, locale.code());
    }
}
