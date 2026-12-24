package com.parkio.auth.application;

import com.parkio.auth.domain.exception.MailBudgetSpentException;
import java.time.Duration;

/**
 * How many mails go out: to one address in 24 hours, all kinds together, and to all addresses in an hour. Without it
 * one address, or a flood of made-up ones, could use up what the mail provider sends for us in a day.
 *
 * <p>Whoever knows an address can use up its mails. That must not keep its owner out, so the mailbox always holds a
 * link that works: the last mail an address gets for now has one, which lives until the next mail can go out
 * ({@link Place#untilNextMail}), and an address without a working link gets one above its own limit.
 *
 * <p>Whoever makes up addresses can use up the hour. That must not keep the others waiting for a mail, so not every
 * {@link Asker} may use all of it.
 */
public interface MailBudget {

    enum Mail {
        /** With a link. */
        LINK,
        /** With a link, to an address that has no other one that works: up to two a day above the address's limit. */
        ONLY_LINK,
        /** Without a link: up to two a day, and never in the last place, which a mail with a link may need. */
        NOTICE
    }

    enum Asker {
        /** A registration, whatever it mails: only while less than two thirds of the hour's mails are used up. */
        REGISTRATION,
        /**
         * Somebody with an account whose address nobody has verified: only while less than five sixths are. Whoever
         * makes up addresses can ask for these mails as well.
         */
        UNVERIFIED,
        /** Somebody with an account whose address is verified: as long as the hour has a mail left. */
        VERIFIED,
        /** An administrator, for somebody else: as long as the hour has a mail left. */
        ADMIN
    }

    /**
     * Counts one mail to the address. Asked right before the mail is handed to the provider, so that what the limits
     * allow is spent on mails that go out.
     *
     * @throws MailBudgetSpentException when no mail may go out now; the implementation has logged and counted it
     */
    Place take(String normalizedEmail, Mail mail, Asker asker);

    /**
     * What one mail has taken.
     *
     * @param untilNextMail how long the address's own limit holds back the next {@link Mail#LINK}; zero when it does not
     */
    record Place(Duration untilNextMail, Runnable uncount) {

        public static final Place WITHOUT_LIMITS = new Place(Duration.ZERO, () -> { });

        /** For a mail that did not go out after all; never throws. */
        public void giveBack() {
            uncount.run();
        }
    }
}
