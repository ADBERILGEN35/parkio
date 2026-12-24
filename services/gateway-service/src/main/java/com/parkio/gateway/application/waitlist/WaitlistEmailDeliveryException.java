package com.parkio.gateway.application.waitlist;

/**
 * Raised when a waitlist row was (or remains) durably stored but outbound email failed.
 * Clients may retry; the pending record is not rolled back.
 */
public class WaitlistEmailDeliveryException extends RuntimeException {

    /** The provider's error status, or 0 when it gave none. */
    private final int providerStatus;

    /** A failure that leaves open whether the mail went out, such as a time-out. */
    public WaitlistEmailDeliveryException(String message, Throwable cause) {
        this(message, cause, 0);
    }

    public WaitlistEmailDeliveryException(String message, Throwable cause, int providerStatus) {
        super(message, cause);
        this.providerStatus = providerStatus;
    }

    /**
     * True when it is certain that nothing went out. A proxy in front of the provider answers 502, 504 or 524, so
     * after those the mail may have gone out all the same, as after a time-out (auth-service has the same rule).
     */
    public boolean nothingWentOut() {
        return providerStatus != 0 && providerStatus != 502 && providerStatus != 504 && providerStatus != 524;
    }

    /** True when the provider does not accept this very mail, for example its address. Others may still go out. */
    public boolean mailNotAccepted() {
        return providerStatus == 400 || providerStatus == 422;
    }
}
