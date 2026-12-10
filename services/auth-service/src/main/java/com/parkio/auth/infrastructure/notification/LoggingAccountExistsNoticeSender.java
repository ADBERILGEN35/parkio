package com.parkio.auth.infrastructure.notification;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.domain.EmailLocale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/** Local/dev sender of the "you already have an account" notice: logs a pseudonym, never the address. */
@Component
@ConditionalOnProperty(prefix = "parkio.email", name = "provider", havingValue = "logging", matchIfMissing = true)
public class LoggingAccountExistsNoticeSender implements AccountExistsNoticeSender {

    private static final Logger log = LoggerFactory.getLogger(LoggingAccountExistsNoticeSender.class);

    private final EmailDeliveryMetrics metrics;
    private final LoginThrottleKeys keys;

    public LoggingAccountExistsNoticeSender(EmailDeliveryMetrics metrics, LoginThrottleKeys keys) {
        this.metrics = metrics;
        this.keys = keys;
    }

    @Override
    public void sendAccountExistsNotice(String email, EmailLocale locale) {
        metrics.emailSent();
        log.info("Account-exists notice requested; emailRef={}, locale={}", keys.logPseudonym(email), locale.code());
    }
}
