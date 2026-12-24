package com.parkio.gateway.application.waitlist;

import java.util.Optional;

/**
 * How many mails the waitlist sends a day, to all addresses together. Without a limit a flood of made-up addresses
 * could use up the mail provider's quota, which the accounts' verification and password mails share.
 */
@FunctionalInterface
public interface WaitlistMailBudget {

    /** Counts one mail of today; empty when today's number is reached. */
    Optional<Place> take();

    /** One counted mail. */
    @FunctionalInterface
    interface Place {

        /** Takes the count back, for a mail that certainly did not go out. Never throws. */
        void giveBack();
    }
}
