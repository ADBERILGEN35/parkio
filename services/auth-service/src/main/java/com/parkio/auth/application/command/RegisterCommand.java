package com.parkio.auth.application.command;

import com.parkio.auth.domain.EmailLocale;

/** Validated registration input (validation happens at the presentation edge). */
public record RegisterCommand(String email, String rawPassword, EmailLocale locale, String inviteToken,
                              String displayName) {

    /** {@code displayName} is optional (D-D5): blank means none; otherwise it is trimmed. */
    public RegisterCommand {
        displayName = displayName == null || displayName.isBlank() ? null : displayName.strip();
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
