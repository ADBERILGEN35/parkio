package com.parkio.auth.application.port;

import com.parkio.auth.domain.EmailLocale;
import java.time.Duration;

/** Sends password reset links. Implementations must not log raw tokens in production. */
public interface PasswordResetEmailSender {

    void sendResetLink(String email, String rawToken, EmailLocale locale);

    /**
     * D-D3 amendment (b, c): "finish your registration: choose a password", for an unverified account that has no
     * usable password. The link is a password-reset link (the same page and token); completing it verifies the
     * address. The default sends the reset mail, for senders without their own copy.
     */
    default void sendFinishRegistrationLink(String email, String rawToken, EmailLocale locale) {
        sendResetLink(email, rawToken, locale);
    }

    /**
     * One of the two mails above when the address gets no further mail for {@code validFor}: the link works that long,
     * and the mail says so. The default sends the usual mail, for senders without their own copy.
     */
    default void sendLastLinkForNow(String email, String rawToken, EmailLocale locale, boolean finishRegistration,
                                    Duration validFor) {
        if (finishRegistration) {
            sendFinishRegistrationLink(email, rawToken, locale);
        } else {
            sendResetLink(email, rawToken, locale);
        }
    }

    default void sendResetLink(String email, String rawToken) {
        sendResetLink(email, rawToken, EmailLocale.TR);
    }
}
