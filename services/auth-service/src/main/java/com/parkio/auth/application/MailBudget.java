package com.parkio.auth.application;

import com.parkio.auth.domain.exception.MailBudgetSpentException;

/**
 * How many mails go out: to one address in 24 hours, all kinds together, and to all addresses in an hour. Without it
 * one address, or a flood of made-up ones, could use up what the mail provider sends for us in a day.
 */
public interface MailBudget {

    /**
     * Counts one mail to the address. Asked right before the mail is handed to the provider, so that what the limits
     * allow is spent on mails that go out.
     *
     * @return takes the count back, for a mail that did not go out after all; never throws
     * @throws MailBudgetSpentException when no mail may go out now; the implementation has logged and counted it
     */
    Runnable take(String normalizedEmail);
}
