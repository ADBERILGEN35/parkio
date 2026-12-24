package com.parkio.auth.infrastructure.notification;

import com.parkio.auth.application.port.EmailDeliveryFailure;

/** Raised when a transactional email was refused by the provider or could not be handed to it. */
public class EmailDeliveryException extends RuntimeException implements EmailDeliveryFailure {

    private final boolean nothingWentOut;

    /** A failure that leaves open whether the provider took the message, such as a time-out. */
    public EmailDeliveryException(String message, Throwable cause) {
        this(message, cause, false);
    }

    private EmailDeliveryException(String message, Throwable cause, boolean nothingWentOut) {
        super(message, cause);
        this.nothingWentOut = nothingWentOut;
    }

    /** The provider answered the request with an error status: it did not take the message. */
    public static EmailDeliveryException refused(String message) {
        return new EmailDeliveryException(message, null, true);
    }

    /** There was no connection to the provider, so it never saw the message. */
    public static EmailDeliveryException notConnected(String message, Throwable cause) {
        return new EmailDeliveryException(message, cause, true);
    }

    @Override
    public boolean nothingWentOut() {
        return nothingWentOut;
    }
}
