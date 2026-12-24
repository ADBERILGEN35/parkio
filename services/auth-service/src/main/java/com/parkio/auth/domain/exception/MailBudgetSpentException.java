package com.parkio.auth.domain.exception;

import java.time.Duration;

/**
 * No mail may go out now: the address had its mails of the day, or all addresses together had those of the hour. An
 * admin who asked for the mail gets it as 429; the public answers never show it.
 */
public class MailBudgetSpentException extends RateLimitedException {

    public MailBudgetSpentException(Duration retryAfter) {
        super("The limit of mails is reached.", retryAfter);
    }
}
