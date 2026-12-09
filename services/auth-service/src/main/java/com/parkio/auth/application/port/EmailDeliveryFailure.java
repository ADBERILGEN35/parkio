package com.parkio.auth.application.port;

/** A send that failed, as a mail sender reports it by throwing. */
public interface EmailDeliveryFailure {

    /**
     * True only when the provider answered that it did not take the message, so nothing went out. After a
     * time-out or a broken connection the message may still have been delivered, and this is false.
     */
    boolean refusedByProvider();
}
