package com.parkio.auth.application.port;

import com.parkio.auth.domain.EmailLocale;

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

    default void sendResetLink(String email, String rawToken) {
        sendResetLink(email, rawToken, EmailLocale.TR);
    }
}
