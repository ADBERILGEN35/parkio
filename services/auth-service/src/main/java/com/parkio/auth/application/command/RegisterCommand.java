package com.parkio.auth.application.command;

import com.parkio.auth.domain.EmailLocale;

/**
 * Validated registration input (validation happens at the presentation edge).
 *
 * @param clientKey the gateway-resolved client, or {@code null} when the request carried none (the shared
 *     unknown client is used), as for a sign-in
 */
public record RegisterCommand(String email, String rawPassword, EmailLocale locale, String inviteToken,
                              String displayName, String clientKey) {

    /** {@code displayName} is optional (D-D5): blank means none; otherwise it is trimmed. */
    public RegisterCommand {
        displayName = displayName == null || displayName.isBlank() ? null : displayName.strip();
    }

    public RegisterCommand(String email, String rawPassword, EmailLocale locale, String inviteToken,
                           String displayName) {
        this(email, rawPassword, locale, inviteToken, displayName, null);
    }

    public RegisterCommand(String email, String rawPassword, EmailLocale locale, String inviteToken) {
        this(email, rawPassword, locale, inviteToken, null);
    }

    public RegisterCommand(String email, String rawPassword) {
        this(email, rawPassword, EmailLocale.TR, null);
    }

    public RegisterCommand(String email, String rawPassword, EmailLocale locale) {
        this(email, rawPassword, locale, null);
    }
}
